/**
 * v1.15.0 — per-user cycle-tracking preferences.
 *
 *  GET   /api/auth/me/cycle-prefs   — current resolved CycleProfileDTO, plus
 *                                      `hasCycleData`: whether there is
 *                                      anything for `DELETE /api/cycle/all`
 *                                      to delete, tracking on or off, and
 *                                      `cycleDataDeletedAt`, which rises with
 *                                      every such deletion.
 *  PATCH /api/auth/me/cycle-prefs   — body `{ enabled?, goal?, rawChartMode?,
 *                                      predictionEnabled?, discreetNotifications?,
 *                                      sensitiveCategoryEncryption?,
 *                                      typicalCycleLength?, typicalPeriodLength?,
 *                                      lutealPhaseLength?, pregnancy? }`. Deep-merges the
 *                                      supplied fields over the persisted row
 *                                      (the notification-prefs precedent) and
 *                                      returns the merged CycleProfileDTO.
 *
 * This route does NOT enforce the cycle gate — it is the surface that
 * FLIPS the gate (`enabled` → `cycleTrackingEnabled`). `enabled` is
 * idempotent last-writer-wins; the route is otherwise idempotent.
 */
import type { z } from "zod";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { getOrCreateCycleProfile, readCycleProfile } from "@/lib/cycle/profile";
import { withUserRowLock } from "@/lib/user-row-lock";
import { isCycleEnabled } from "@/lib/cycle/enabled";
import { cycleDataStillStands } from "@/lib/cycle/deletion-guard";
import { cycleDeletionMark, hasStoredCycleData } from "@/lib/cycle/stored-data";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { toCycleProfileDTO } from "@/lib/cycle/dto";
import {
  cyclePrefsSchema,
  mergePregnancyPatch,
  pregnancyPatchProblem,
} from "@/lib/validations/cycle";
import { deletedInHealthLogRefusal } from "@/lib/sync/tombstone-repost-response";
import { forecastActive, toProfileInput } from "@/lib/cycle/engine-adapter";
import {
  pregnancyFieldsOf,
  pregnancyWriteData,
} from "@/lib/cycle/pregnancy-store";
import { moodDateKey } from "@/lib/mood/date-key";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { enqueueWalletRefresh } from "@/lib/emergency-card/wallet-pass/queues";

/** The owner's calendar day, the day every cycle date is counted on. */
function ownerToday(timezone: string | null | undefined): string {
  return moodDateKey(new Date(), timezone ?? DEFAULT_TIMEZONE);
}

export const dynamic = "force-dynamic";

const PATCH_RATE_LIMIT = 60;
const PATCH_WINDOW_MS = 60_000;

export const GET = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "auth.me.cycle-prefs.get" } });

  // A read writes nothing: the row is made by the first PATCH.
  const profile = await readCycleProfile(user.id);
  const resolved = isCycleEnabled(user.gender, profile);
  return apiSuccess({
    ...toCycleProfileDTO(profile, resolved, ownerToday(user.timezone)),
    hasCycleData: await hasStoredCycleData(prisma, user.id, profile),
    cycleDataDeletedAt: profile.dataDeletionMark?.toISOString() ?? null,
  });
});

/** The fields `DELETE /api/cycle/all` clears on the profile. */
function carriesCycleData(p: z.infer<typeof cyclePrefsSchema>): boolean {
  return [
    p.goal,
    p.pregnancy,
    p.typicalCycleLength,
    p.typicalPeriodLength,
    p.lutealPhaseLength,
  ].some((value) => value !== undefined);
}

export const PATCH = apiHandler(async (req: Request) => {
  const { user } = await requireAuth();
  const deletionMark = await cycleDeletionMark(prisma, user.id);

  const rl = await checkRateLimit(
    `cycle-prefs:patch:${user.id}`,
    PATCH_RATE_LIMIT,
    PATCH_WINDOW_MS,
  );
  if (!rl.allowed) {
    const response = apiError("Too many requests", 429);
    for (const [k, v] of Object.entries(rateLimitHeaders(rl))) {
      response.headers.set(k, v);
    }
    return response;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("Invalid JSON body", 400, {
      errorCode: "cycle-prefs.body.invalid_json",
    });
  }

  const parsed = cyclePrefsSchema.safeParse(body ?? {});
  if (!parsed.success) {
    annotate({
      action: { name: "auth.me.cycle-prefs.patch.invalid_shape" },
      meta: { issues: parsed.error.issues.length },
    });
    return returnAllZodIssues(parsed.error, 422, {
      errorCode: "cycle-prefs.invalid",
    });
  }

  const p = parsed.data;
  const today = ownerToday(user.timezone);

  // Ensure the row exists, then deep-merge: only the supplied fields are
  // touched; siblings are left untouched (field-by-field, no mass
  // assignment). `enabled` maps onto the `cycleTrackingEnabled` column.
  // The pregnancy state is one sealed document, read, merged and written
  // back whole, so the read and the write run under the account's row lock:
  // two overlapping saves (the start date from one tab, the due date from
  // another) would otherwise both read the same document and the later one
  // would drop the earlier one's date.
  const written = await withUserRowLock(user.id, async (tx) => {
    const stored = await getOrCreateCycleProfile(user.id, tx);
    // What the deletion cleared is not written back by a save that was under
    // way. A save of switches alone goes through.
    if (
      carriesCycleData(p) &&
      !(await cycleDataStillStands(tx, user.id, deletionMark))
    ) {
      return null;
    }

    // The pregnancy state merges over the stored columns and is checked
    // as a whole: a patch that only moves the due date must still agree with
    // the first day already stored.
    const pregnancy = p.pregnancy
      ? mergePregnancyPatch(pregnancyFieldsOf(stored), p.pregnancy)
      : null;
    if (pregnancy) {
      const problem = pregnancyPatchProblem(pregnancy, today);
      if (problem) return { problem };
    }

    const updated = await tx.cycleProfile.update({
      where: { userId: user.id },
      data: {
        ...(p.enabled !== undefined && { cycleTrackingEnabled: p.enabled }),
        ...(p.goal !== undefined && { goal: p.goal }),
        ...(p.secondarySymptom !== undefined && {
          secondarySymptom: p.secondarySymptom,
        }),
        ...(p.rawChartMode !== undefined && { rawChartMode: p.rawChartMode }),
        ...(p.predictionEnabled !== undefined && {
          predictionEnabled: p.predictionEnabled,
        }),
        ...(p.discreetNotifications !== undefined && {
          discreetNotifications: p.discreetNotifications,
        }),
        ...(p.sensitiveCategoryEncryption !== undefined && {
          sensitiveCategoryEncryption: p.sensitiveCategoryEncryption,
        }),
        ...(p.typicalCycleLength !== undefined && {
          typicalCycleLength: p.typicalCycleLength,
        }),
        ...(p.typicalPeriodLength !== undefined && {
          typicalPeriodLength: p.typicalPeriodLength,
        }),
        ...(p.lutealPhaseLength !== undefined && {
          lutealPhaseLength: p.lutealPhaseLength,
        }),
        ...(pregnancy &&
          pregnancyWriteData({ ...pregnancy, ownerDecided: true })),
      },
    });
    return { updated };
  });
  if (written === null) return deletedInHealthLogRefusal("cyclePrefs", null);
  if ("problem" in written) {
    return apiError("Invalid pregnancy dates", 422, {
      errorCode: written.problem,
    });
  }
  const { updated } = written;

  // A profile that admits no forecast (prediction off, the raw view, a
  // pregnancy) takes the cached one with it at once, so the reminder cron has
  // nothing left to push from; the refresh job writes a new one once the
  // profile admits it again.
  if (!forecastActive(toProfileInput(updated), today)) {
    await prisma.cyclePrediction.deleteMany({ where: { userId: user.id } });
  }

  const resolved = isCycleEnabled(user.gender, updated);
  // The typical lengths, the prediction switch and tracking itself all feed
  // the dashboard's cycle line, which is cached in the digest extras cell.
  invalidateUserHealthContext(user.id);

  await auditLog("user.cycle-prefs.update", {
    userId: user.id,
    ipAddress: getClientIp(req),
    details: { changed: Object.keys(p) },
  });

  annotate({
    action: { name: "user.cycle_prefs.update" },
    meta: { changed: Object.keys(p), enabled: resolved },
  });

  await enqueueWalletRefresh(user.id);
  return apiSuccess(toCycleProfileDTO(updated, resolved, today));
});
