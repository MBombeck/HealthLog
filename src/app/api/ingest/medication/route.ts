import { prisma } from "@/lib/db";
import { createAdHocIntake } from "@/lib/medications/ad-hoc-intake";
import { apiHandler } from "@/lib/api-handler";
import { annotate, getEvent } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import {
  apiSuccess,
  apiError,
  getClientIp,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { hashToken } from "@/lib/auth/hmac";
import { isTokenExpired } from "@/lib/auth/token-state";
import { pendingDeletionOf } from "@/lib/account-deletion/pending";
import {
  checkAuthSurfaceRateLimit,
  checkRateLimit,
  rateLimitHeaders,
  type RateLimitResult,
} from "@/lib/rate-limit";
import { externalIntakeSchema } from "@/lib/validations/medication";
import {
  unstableExternalIdMeta,
  unstableExternalIdShape,
} from "@/lib/validations/external-id";
import { isApiGloballyEnabled } from "@/lib/app-settings";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import {
  applyCanonicalSlotWrite,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { recordedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { findKeyedIntake } from "@/lib/medications/scheduling/replaced-outcome";
import { claimTake } from "@/lib/medications/scheduling/slot-move";
import { ingestAnswer, type IngestCall } from "@/lib/medications/ingest-answer";
import { ingestScope } from "@/lib/medications/ingest-scope";
import { impliedDose } from "@/lib/medications/merge/strength";
import { resolveNewTake } from "@/lib/medications/scheduling/nearest-open-slot";
import { isP2002 } from "@/lib/prisma-errors";
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { isRecordOnly } from "@/lib/medications/intake-tracking";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { refuseUntrackedIntake } from "@/lib/medications/route-guards";
import { NextRequest } from "next/server";
import type { z } from "zod/v4";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60 * 1000;

/** The 429, with the standard headers and the standard error envelope. */
function tooManyRequests(rl: RateLimitResult) {
  const response = apiError("Rate limit exceeded", 429, {
    errorCode: "ingest.rate_limited",
  });
  for (const [key, value] of Object.entries(rateLimitHeaders(rl))) {
    response.headers.set(key, value);
  }
  return response;
}

/**
 * Refuse a caller that presented no usable token, capped on the way out.
 *
 * The bucket is the caller's ADDRESS, because that is the only identity an
 * unauthenticated request has. `checkAuthSurfaceRateLimit` is the shared
 * helper for exactly this shape: it keys on the trusted-proxy IP normally,
 * and when the proxy chain does not match the configured hop count it routes
 * every anonymous caller into one tight global bucket instead of the
 * free-for-all that a shared `"unknown"` cell would be.
 */
async function refuseUnauthenticated(request: NextRequest, message: string) {
  const rl = await checkAuthSurfaceRateLimit(
    request,
    "ingest:ip",
    RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!rl.allowed) return tooManyRequests(rl);
  return apiError(message, 401);
}

/**
 * External medication ingest endpoint.
 * Auth: Bearer token (hashed and looked up in api_tokens table).
 * Idempotent via idempotencyKey.
 * Rate limit: 60 requests per minute per TOKEN (per client IP for a request
 * that presents no valid one).
 */
/**
 * The tails of an ingested dose, the same as a web take's: the caches (the
 * ingest is an interactive dose record; the next read must reflect it rather
 * than wait out the TTL), the cross-device intake sync (the hook is no
 * device, so none is excluded), and the compliance rollup of its day.
 */
async function afterIngestedDose(input: {
  userId: string;
  medicationId: string;
  scheduledFor: Date;
  tz: string | null;
  event: MedicationIntakeEvent;
}): Promise<void> {
  afterDoseChange({
    scope: "intakes",
    userId: input.userId,
    originDeviceToken: null,
    recorded: recordedEventOf(input.event, "INTEGRATION"),
  });
  await refreshDoseSlot(input);
}

/**
 * The active medication `name` names for this token. The name is matched
 * case-insensitively with surrounding and repeated whitespace folded, so
 * "Ramipril " and "ramipril" both find "Ramipril". Active is the one rule
 * (`isMedicationActiveAt` at the take's instant): the switch on and the
 * course not over, so a finished course of the same name never takes the
 * dose. Of several active medications of one name, the one in the token's
 * scope wins, then the oldest, so the choice is stable. A medication also
 * answers to the scope and the name of an Apple Health one merged into it
 * (#2247), its own name first. Null when none in scope matches.
 */
async function findIngestMedication(
  token: { userId: string; permissions: string[] },
  name: string,
  at: Date,
  timeZone: string,
) {
  const fullAccess = token.permissions.includes("*");
  const inScope = (id: string) =>
    fullAccess || token.permissions.includes(ingestScope(id));
  const wanted = foldMedicationName(name);
  const candidates = (
    await prisma.medication.findMany({
      where: { userId: token.userId, active: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: {
        merges: {
          select: {
            medicationId: true,
            medication: { select: { name: true, dose: true } },
          },
        },
      },
    })
  ).filter(
    (m) =>
      (inScope(m.id) || m.merges.some((x) => inScope(x.medicationId))) &&
      isMedicationActiveAt(m, at, timeZone),
  );
  const named = (name: string) => foldMedicationName(name) === wanted;
  const found =
    candidates.find((m) => named(m.name)) ??
    candidates.find((m) => m.merges.some((x) => named(x.medication.name)));
  if (!found) return null;
  // Sent for the merged one, a dose is of that one's strength.
  const merged = found.merges.find(
    (x) => !inScope(found.id) || !named(found.name),
  );
  return {
    ...found,
    dosePerTake: merged ? impliedDose(merged.medication, found) : null,
  };
}

/**
 * The person's zone. The external ingest path runs without a User record in
 * scope; the course check, band attribution and the compliance recompute all
 * anchor on the person's local day.
 */
async function ingestTimezone(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  return user?.timezone || DEFAULT_TIMEZONE;
}

/**
 * The answer to a key already stored: the dose it recorded for a retry of the
 * same take (200), a refusal for a key of another medication, and a refusal
 * by name for a key that comes back a day later. A retry arrives within
 * moments; a key reused a day later is a fixed key used for a new take, and
 * answering it as a replay recorded nothing and left the day's dose open.
 */
async function replayAnswer(
  userId: string,
  medicationId: string,
  userTz: string,
  call: IngestCall,
) {
  const existing = await findKeyedIntake(prisma, userId, call.idempotencyKey);
  if (!existing) return null;
  if (existing.medicationId !== medicationId) {
    return apiError("Idempotency key already used for another medication", 409);
  }
  if (
    existing.createdAt instanceof Date &&
    Date.now() - existing.createdAt.getTime() > KEY_REPLAY_WINDOW_MS
  ) {
    return apiError(
      "idempotencyKey was used for an earlier take; send one key per take",
      409,
      { errorCode: "ingest.idempotencyKey.reused" },
    );
  }
  // An ad-hoc dose sits on its own instant, which the person can edit.
  const slot = call.readsStored
    ? null
    : await resolveForcedSlotForWrite({
        userId,
        medicationId,
        userTz,
        slotInstant: existing.scheduledFor,
      });
  // A key the row no longer carries: somebody corrected the dose since.
  const own = existing.idempotencyKey === call.idempotencyKey;
  return apiSuccess(
    ingestAnswer(existing, call, { own, alreadyTaken: false, slot }),
  );
}

/** How long a key answers as a replay of its own take: one day. */
const KEY_REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

function foldMedicationName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
}

/** A dose reported twice: no new dose, the recorded one named. */
function alreadyTakenAnswer(
  row: MedicationIntakeEvent,
  call: IngestCall,
  slot: Date | null,
) {
  annotate({
    action: { name: "ingest.medication.already_taken" },
    meta: { medication_id: row.medicationId, event_id: row.id },
  });
  return apiSuccess(
    ingestAnswer(row, call, { own: false, alreadyTaken: true, slot }),
  );
}

/** Log and audit a body the schema refused, without its free text. */
function recordInvalidIntake(userId: string) {
  return (error: z.ZodError, body: unknown) => {
    const shape = unstableExternalIdShape(body, "idempotencyKey");
    annotate({
      action: { name: "ingest.medication.validation-failed" },
      meta: {
        issue_count: error.issues.length,
        ...(shape ? unstableExternalIdMeta("medication.ingest", [shape]) : {}),
      },
    });
    // Free-text `medicationName` and `idempotencyKey` stay out of the row.
    const auditIssues = sanitiseZodIssues(error.issues, {
      stripValuesFromMessage: true,
    });
    fireAndForget(
      () =>
        auditLog("ingest.medication.validation-failed", {
          userId,
          details: { issues: auditIssues },
        }),
      { action: "audit.log.write" },
    );
  };
}

/**
 * The standalone row of a take no slot answers. Two openings of the box
 * within a minute are one dose, and two requests racing on one key are one
 * row: the second answers with the first.
 */
async function createAdHocIngest(input: {
  userId: string;
  medicationId: string;
  takenAt: Date;
  doseTaken: string | null;
  idempotencyKey: string;
}): Promise<{ kind: "created" | "existing"; row: MedicationIntakeEvent }> {
  const recent = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      deletedAt: null,
      skipped: false,
      takenAt: {
        gte: new Date(input.takenAt.getTime() - 60_000),
        lte: new Date(input.takenAt.getTime() + 60_000),
      },
    },
  });
  const held = recent && (await claimTake(prisma, recent, "INTEGRATION"));
  if (held) return { kind: "existing", row: held };
  try {
    const row = await createAdHocIntake(prisma, {
      userId: input.userId,
      medicationId: input.medicationId,
      scheduledFor: input.takenAt,
      takenAt: input.takenAt,
      skipped: false,
      doseTaken: input.doseTaken,
      source: "API",
      takenVia: "INTEGRATION",
      idempotencyKey: input.idempotencyKey,
    });
    return { kind: "created", row };
  } catch (err) {
    if (!isP2002(err)) throw err;
    const raced = await prisma.medicationIntakeEvent.findFirst({
      where: { userId: input.userId, idempotencyKey: input.idempotencyKey },
    });
    if (!raced) throw err;
    return { kind: "existing", row: raced };
  }
}

export const POST = apiHandler(async (request: NextRequest) => {
  annotate({ action: { name: "ingest.medication" } });

  if (!(await isApiGloballyEnabled())) {
    return apiError("API is globally disabled", 403);
  }

  const ip = getClientIp(request);

  // Extract bearer token
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return refuseUnauthenticated(request, "Authorization header required");
  }

  const token = authHeader.slice(7);
  const tokenHashValue = hashToken(token);

  const apiToken = await prisma.apiToken.findUnique({
    where: { tokenHash: tokenHashValue },
    select: {
      id: true,
      userId: true,
      permissions: true,
      revoked: true,
      expiresAt: true,
      lastUsedAt: true,
    },
  });

  // A pending account's token is refused, as `resolveBearerToken` does.
  const pending = apiToken && (await pendingDeletionOf(apiToken.userId));
  if (!apiToken || apiToken.revoked || pending) {
    return refuseUnauthenticated(request, "Invalid or revoked token");
  }

  if (isTokenExpired(apiToken.expiresAt)) {
    return refuseUnauthenticated(request, "Token expired");
  }

  // A bridge is identified by its TOKEN, not by the address it dials from:
  // keyed `ingest:${ip}`, every integration behind one NAT (a chat bridge, a
  // button, a home-automation rule: the normal household) shared one 60/min
  // cell and one chatty bridge starved the rest. So the lookup runs before
  // the limiter, one indexed read ahead of the `rate_limits` upsert; a token
  // that does not resolve is still capped on the per-IP bucket, earlier.
  const rl = await checkRateLimit(
    `ingest:token:${apiToken.id}`,
    RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!rl.allowed) return tooManyRequests(rl);

  if (
    !apiToken.permissions.includes("*") &&
    !apiToken.permissions.includes("medication:ingest")
  ) {
    return apiError("Insufficient permissions", 403);
  }

  // Annotate auth after verification
  getEvent()?.setAuth({
    user_id: apiToken.userId,
    auth_method: "api_key",
  });

  // Update lastUsedAt
  await prisma.apiToken.update({
    where: { id: apiToken.id },
    data: { lastUsedAt: new Date() },
  });

  // v1.4.43 — external native ingest is a bulk-source; surface
  // every Zod issue so a Telegram-bridge or HomeAssistant
  // integration sees the full validation shape at once. Audit
  // breadcrumb keyed `ingest.medication.validation-failed`.
  const parsed = await parseJsonBody(request, externalIntakeSchema, {
    maxBytes: 64 * 1024,
    onInvalid: recordInvalidIntake(apiToken.userId),
  });
  if (!parsed.ok) return parsed.error;

  const { medicationName, takenAt, idempotencyKey } = parsed.data;

  const userTz = await ingestTimezone(apiToken.userId);
  const effectiveTakenAt = takenAt ?? new Date();
  const medication = await findIngestMedication(
    apiToken,
    medicationName,
    effectiveTakenAt,
    userTz,
  );
  // Unknown and out-of-scope names get one answer, so nothing leaks.
  if (!medication) {
    return apiError(
      "No active medication this token may record matches medicationName",
      404,
      { errorCode: "ingest.medication.notFound" },
    );
  }

  const call: IngestCall = {
    readsStored: apiToken.permissions.includes("*"),
    takenAt: effectiveTakenAt,
    idempotencyKey,
  };

  // Replay after the scope check, for this medication only (key is per user).
  const replay = await replayAnswer(
    apiToken.userId,
    medication.id,
    userTz,
    call,
  );
  if (replay) return replay;

  // A record-only medication takes no new dose — the same refusal every
  // dose-writing route gives (iOS #116, item 15). Checked after the scope
  // gate so a token without this medication's scope learns nothing about it.
  if (isRecordOnly(medication)) return refuseUntrackedIntake();

  // v1.16.9 — attribute the take to its scheduled slot by window-band
  // membership, the SAME engine the per-medication intake route and the
  // read ledger consume. The bare create this replaces anchored every
  // ingest at `scheduledFor = takenAt`, leaving the slot's pending
  // REMINDER row open: the reminder kept firing, the ledger showed an
  // ad-hoc take PLUS a missed slot, and the today feed still said "due".
  const attribution = await resolveSlotForWriteByBand({
    userId: apiToken.userId,
    medicationId: medication.id,
    userTz,
    takenAt: effectiveTakenAt,
  });

  // The nearest open slot, or the dose this repeats (`nearest-open-slot.ts`).
  const resolution = await resolveNewTake({
    userId: apiToken.userId,
    medicationId: medication.id,
    userTz,
    takenAt: effectiveTakenAt,
    bandSlot: attribution.slotInstant,
    takenVia: "INTEGRATION",
  });
  if (resolution.kind === "alreadyTaken") {
    return alreadyTakenAnswer(
      resolution.row,
      call,
      resolution.row.scheduledFor,
    );
  }

  let event;
  if (resolution.kind === "slot") {
    // Scheduled dose — converge onto the one canonical slot row (the
    // pending REMINDER row when one exists) through the shared upsert:
    // H1 deterministic selection, C2 no-downgrade, P2002-safe create.
    const applied = await applyCanonicalSlotWrite({
      client: prisma,
      userId: apiToken.userId,
      medicationId: medication.id,
      canonicalSlot: resolution.slot,
      takenAt: effectiveTakenAt,
      skipped: false,
      isExplicitTaken: true,
      isExplicitSkip: false,
      idempotencyKey,
      createSource: "API",
      doseTaken: medication.dosePerTake,
      attributionSource: resolution.attributionSource,
      takenVia: "INTEGRATION",
    });
    if (applied.alreadyTaken) {
      return alreadyTakenAnswer(applied.row, call, resolution.slot);
    }
    event = applied.row;
  } else {
    // Ad-hoc / PRN / off-window — standalone row under the documented
    // contract (`scheduledFor = takenAt`).
    const adHoc = await createAdHocIngest({
      userId: apiToken.userId,
      medicationId: medication.id,
      takenAt: effectiveTakenAt,
      doseTaken: medication.dosePerTake,
      idempotencyKey,
    });
    if (adHoc.kind === "existing") {
      return alreadyTakenAnswer(adHoc.row, call, null);
    }
    event = adHoc.row;
  }

  await auditLog("medication.ingest.external", {
    userId: apiToken.userId,
    ipAddress: ip,
    details: {
      medicationId: medication.id,
      eventId: event.id,
      tokenId: apiToken.id,
    },
  });

  annotate({
    meta: {
      medication_id: medication.id,
      event_id: event.id,
      slot_resolved: resolution.kind === "slot",
    },
  });

  await afterIngestedDose({
    userId: apiToken.userId,
    medicationId: medication.id,
    scheduledFor: event.scheduledFor,
    tz: userTz,
    event,
  });

  const slot = resolution.kind === "slot" ? resolution.slot : null;
  return apiSuccess(
    ingestAnswer(event, call, { own: true, alreadyTaken: false, slot }),
    201,
  );
});
