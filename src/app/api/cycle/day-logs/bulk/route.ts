/**
 * `POST /api/cycle/day-logs/bulk` — Outbox / HealthKit drain
 * (ios-contract §2.B / §3).
 *
 * The route iOS's Outbox flushes to. Per-entry UPSERT keyed on the
 * NULL-distinct `(userId, source, externalId)` (or `(userId, date)`
 * when no externalId). Capped at 500, wrapped in `withIdempotency`,
 * rate-limited `cycle:day-logs:bulk:{userId}` 60/min. Always 200; each
 * entry carries `{ index, status, id?, externalId?, reason? }` where
 * status is `inserted` | `duplicate` | `updated` | `skipped`. `updated`
 * = an externalId re-post that changed a field; `duplicate` = an
 * unchanged re-post.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import {
  apiSuccess,
  apiError,
  getClientIp,
  returnAllZodIssues,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { markNotReplayable, withIdempotency } from "@/lib/idempotency";
import { withIngestAdmission } from "@/lib/ingest/admission";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCycleEnabled } from "@/lib/cycle/gate";
import { isContentRefusal, isP2002 } from "@/lib/prisma-errors";
import {
  cycleBulkSchema,
  MAX_CYCLE_BULK_ENTRIES,
} from "@/lib/validations/cycle";
import {
  classifyExternalId,
  unstableExternalIdMeta,
  UNSTABLE_EXTERNAL_ID_REASON,
  type UnstableExternalIdShape,
} from "@/lib/validations/external-id";
import {
  upsertCycleDayLog,
  type DayLogWriteResult,
} from "@/lib/cycle/day-log-write";
import { DELETED_IN_HEALTHLOG_ENTRY } from "@/lib/sync/tombstone-repost";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { cycleDeletionMark } from "@/lib/cycle/stored-data";

const BATCH_RATE_LIMIT_MAX = 60;
const BATCH_RATE_LIMIT_WINDOW_MS = 60 * 1000;

type EntryStatus = "inserted" | "duplicate" | "updated" | "skipped";
interface EntryResult {
  index: number;
  status: EntryStatus;
  id?: string;
  externalId?: string;
  reason?: string;
}

/**
 * The entry's answer for one write. A refused write is an Apple Health
 * re-post of a day the person deleted in HealthLog: nothing was written
 * (`tombstone-repost.ts`).
 */
function entryOutcome(r: DayLogWriteResult): {
  status: EntryStatus;
  reason?: string;
} {
  if (r.refused) return DELETED_IN_HEALTHLOG_ENTRY;
  if (!r.existed) return { status: "inserted" };
  return { status: r.changed ? "updated" : "duplicate" };
}

/**
 * The entry's answer for a write that failed, in a stable closed set of reason
 * codes: the raw driver message can carry column, constraint or value
 * fragments, and `annotate` meta is not run through the central redactor, so
 * only the reason and the Prisma code are recorded (QA M-sec1).
 */
function failedOutcome(
  err: unknown,
  index: number,
): "constraint" | "upsert_failed" {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  // A day and an externalId held by two rows collide on every try.
  const reason =
    isContentRefusal(err) || isP2002(err) ? "constraint" : "upsert_failed";
  annotate({
    action: { name: "cycle.bulk.entry-failed" },
    meta: {
      index,
      reason,
      error_code: typeof code === "string" ? code : "unknown",
    },
  });
  return reason;
}

function countOf(results: EntryResult[], status: EntryStatus): number {
  return results.filter((r) => r.status === status).length;
}

export const POST = apiHandler(
  withIngestAdmission(withIdempotency<[NextRequest]>(postBulk)),
);

async function postBulk(request: NextRequest): Promise<Response> {
  // Metered by this route's own bulk bucket below, not the shared per-account
  // write bucket: the native client syncs through here in bursts (see
  // `meterAccountWrite`).
  const { user } = await requireAuth(undefined, { writeBucket: "own" });

  const gate = await requireCycleEnabled(user.id, user.gender);
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(
    `cycle:day-logs:bulk:${user.id}`,
    BATCH_RATE_LIMIT_MAX,
    BATCH_RATE_LIMIT_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many bulk submissions, try again later", 429);
  }

  const { data: rawBody, error: jsonError } = await safeJson(request, {
    maxBytes: 2 * 1024 * 1024,
  });
  if (jsonError) return jsonError;

  if (
    typeof rawBody === "object" &&
    rawBody !== null &&
    "entries" in rawBody &&
    Array.isArray((rawBody as { entries: unknown }).entries) &&
    (rawBody as { entries: unknown[] }).entries.length > MAX_CYCLE_BULK_ENTRIES
  ) {
    return apiError(
      `Batch exceeds the ${MAX_CYCLE_BULK_ENTRIES}-entry limit`,
      422,
      { errorCode: "cycle.bulk.too_large" },
    );
  }

  const parsed = cycleBulkSchema.safeParse(rawBody);
  if (!parsed.success) {
    annotate({
      action: { name: "cycle.bulk.validation-failed" },
      meta: { issue_count: sanitiseZodIssues(parsed.error.issues).length },
    });
    return returnAllZodIssues(parsed.error, 422, {
      errorCode: "cycle.bulk.invalid",
    });
  }

  const { entries } = parsed.data;
  const tz = user.timezone ?? DEFAULT_TIMEZONE;

  // A "delete all cycle data" that lands while this runs stops the rest.
  const deletionMark = await cycleDeletionMark(prisma, user.id);

  // Hoist cycle attribution + the invariant encryption flag out of the loop:
  // load the user's cycle start dates once and resolve the owning span in
  // memory (latest start <= date), instead of a findOwningCycleId query per
  // entry (up to 500) + a profile read per entry (QA M-3 / round-1 N+1).
  const cycleRows = await prisma.menstrualCycle.findMany({
    where: { userId: user.id, deletedAt: null },
    orderBy: { startDate: "asc" },
    select: { id: true, startDate: true },
  });
  const owningCycleId = (date: string): string | null => {
    let id: string | null = null;
    for (const c of cycleRows) {
      if (c.startDate <= date) id = c.id;
      else break;
    }
    return id;
  };
  const encryptSensitive = gate.profile.sensitiveCategoryEncryption;

  const results: EntryResult[] = [];
  const unstableShapes: UnstableExternalIdShape[] = [];

  // Set once a write failed for a reason that is not the entry's: the rest of
  // the batch would wait as long again, and is sent again with that entry.
  let stopped = false;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    // The `(userId, source, externalId)` upsert key is only idempotent
    // while the id is STABLE across client launches. An id that rotates
    // per process (an object description carrying a memory address)
    // never matches its own earlier row, so every re-post mints another
    // day log. Refused per entry — one bad row must not stop the rest of
    // the batch landing.
    const unstable =
      entry.externalId === undefined
        ? null
        : classifyExternalId(entry.externalId);
    if (unstable) {
      unstableShapes.push(unstable);
      results.push({
        index: i,
        status: "skipped",
        reason: UNSTABLE_EXTERNAL_ID_REASON,
        externalId: entry.externalId,
      });
      continue;
    }

    if (stopped) {
      results.push({
        index: i,
        status: "skipped",
        reason: "upsert_failed",
        ...(entry.externalId ? { externalId: entry.externalId } : {}),
      });
      continue;
    }

    try {
      const cycleId = owningCycleId(entry.date);
      const r = await upsertCycleDayLog(
        user.id,
        entry,
        tz,
        cycleId,
        encryptSensitive,
        { refuseDeletedInHealthLog: true, deletionMark },
      );

      const { status, reason } = entryOutcome(r);
      results.push({
        index: i,
        status,
        ...(reason ? { reason } : {}),
        ...(r.id ? { id: r.id } : {}),
        ...(entry.externalId ? { externalId: entry.externalId } : {}),
      });
    } catch (err: unknown) {
      const reason = failedOutcome(err, i);
      stopped = reason === "upsert_failed";
      results.push({
        index: i,
        status: "skipped",
        reason,
        ...(entry.externalId ? { externalId: entry.externalId } : {}),
      });
    }
  }

  const inserted = countOf(results, "inserted");
  const updated = countOf(results, "updated");
  const duplicates = countOf(results, "duplicate");
  const skipped = countOf(results, "skipped");

  await auditLog("cycle.bulk.ingest", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      processed: entries.length,
      inserted,
      updated,
      duplicates,
      skipped,
    },
  });

  // Landed rows change the cycle context the cached analytics / snapshot /
  // digest cells carry — evict the analytics bucket.
  if (inserted > 0 || updated > 0) {
    invalidateUserHealthContext(user.id);
  }

  annotate({
    action: { name: "cycle.bulk.ingest" },
    meta: {
      processed: entries.length,
      inserted,
      updated,
      duplicates,
      skipped,
      ...(unstableShapes.length > 0
        ? unstableExternalIdMeta("cycle.day_log.bulk", unstableShapes)
        : {}),
    },
  });

  const response = apiSuccess({
    processed: entries.length,
    inserted,
    updated,
    duplicates,
    skipped,
    entries: results,
  });
  // `upsert_failed` is a write that did not happen, not a verdict on the
  // entry, and the client sends it again. Marked so the idempotency layer
  // does not cache this answer, and a retry under the same key writes instead
  // of replaying the failure.
  if (results.some((r) => r.reason === "upsert_failed")) {
    markNotReplayable(response);
  }
  return response;
}
