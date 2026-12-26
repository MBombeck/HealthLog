/**
 * The workout batch ingest behind `POST /api/workouts/batch`, from a parsed
 * and admitted batch to the per-entry answer: the first pass, the write-time
 * cross-source dedup, the duplicate probe and plan, the write, then the
 * audit row, the record detection, the wide event, the cache and the
 * arrivals. The route owns authentication, the rate limit, the body caps and
 * the response envelope.
 */
import type { RecordWriteOrigin } from "@/lib/sync/tombstone-repost";
import type { MeasurementSource, Prisma } from "@/generated/prisma/client";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { refusalFigures, type BatchCaller } from "@/lib/http/final-reasons";
import { enqueuePrDetection } from "@/lib/jobs/pr-detection";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { emitDataArrival } from "@/lib/arrivals/emit-shared";
import { unstableExternalIdMeta } from "@/lib/validations/external-id";
import { prisma } from "@/lib/db";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import type { OmittedParts } from "@/lib/workouts/batch-ingest-parse";
import { omittedAnswer } from "@/lib/workouts/omit-invalid-parts";
import { batchWorkoutTwins } from "@/lib/workouts/batch-dedup";
import {
  adoptExportTypes,
  isHealthKitWorkout,
} from "@/lib/workouts/export-healthkit-twins";
import { hkActivityTypeOf } from "@/lib/workouts/iphone-app-sport";
import {
  AMBIGUOUS_APP_SPORTS,
  typeStoredAppWorkouts,
  withSettledSports,
} from "@/lib/workouts/stored-sport";
import {
  WORKOUT_DELETED_IN_HEALTHLOG_REASON,
  withoutDeletedWorkouts,
} from "@/lib/workouts/tombstones";

import {
  prepareWorkouts,
  type EntryResult,
  type PreparedWorkout,
  type WorkoutEntry,
} from "./entries";
import { handOverParts } from "./hand-over";
import { sayWhetherStored } from "./stored-beside-refusal";
import { planWorkoutWrites } from "./plan";
import { adoptStoredTwins } from "./twins";
import { writeWorkoutPlan, type WriteOutcome } from "./write";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

// Push-suppression threshold for workout PRs. A batch larger than this fires
// the detection job with `silent: true` so a multi-year HKWorkout backfill
// doesn't spam the user with hundreds of pushes. Matches the
// measurements-batch threshold so behaviour stays uniform across both ingest
// paths.
const PR_DETECTION_SILENT_THRESHOLD = 50;

export interface WorkoutBatchInput {
  userId: string;
  /**
   * `file-import` for a file the person imports on purpose (a FIT file):
   * it lifts the deletions of the workouts it holds. A sync by default.
   */
  origin?: RecordWriteOrigin;
  scoped: boolean;
  /** The account's opt-in: a GPS track is kept only when it is on. */
  keepRoutes: boolean;
  /** `User.sourcePriorityJson`, the ladder the write-time picker walks. */
  sourcePriorityJson: unknown;
  workouts: WorkoutEntry[];
  /** The parts the parse left out of an entry, for its answer to name. */
  omittedParts?: OmittedParts;
  ipAddress: string | null;
  /** The client behind the request, for the figures of refused entries. */
  caller?: BatchCaller;
  /**
   * Server-side importers only. The source every entry is written under;
   * see `prepareWorkouts`.
   */
  sourceOverride?: MeasurementSource;
  /**
   * What an entry that matches no stored workout by key does when a stored
   * workout of another source duplicates it. `keep` (the client routes)
   * inserts it and lets the reads hide whichever loses; `adopt` (a file
   * import) hands its series and track to the stored twin instead, see
   * `./twins.ts`.
   */
  twins?: "keep" | "adopt";
  /**
   * Only add series and tracks to stored workouts, never insert one (the
   * Garmin activity file, whose workout the activity list already wrote).
   * An entry with nothing to attach to is reported `skipped`.
   */
  enrichOnly?: boolean;
  /** The audit action; the batch route's by default. */
  auditAction?: string;
}

/** The skip reason of an `enrichOnly` entry with no stored workout. */
export const NO_STORED_WORKOUT_REASON = "no_stored_workout";

/** The response body of the workout batch route. */
export interface WorkoutBatchResult {
  processed: number;
  inserted: number;
  duplicates: number;
  skipped: Array<{ index: number; reason: string }>;
  entries: EntryResult[];
}

const NOTHING_WRITTEN: WriteOutcome = {
  insertedCount: 0,
  enrichedCount: 0,
  updatedCount: 0,
  duplicates: 0,
  insertedIdByIndex: new Map(),
  overwrittenIdByIndex: new Map(),
  foldedExportIndices: new Set(),
};

export function ingestWorkoutBatch(
  input: WorkoutBatchInput,
): Promise<WorkoutBatchResult> {
  return withSettledSports(input.userId, () => ingestBatch(input));
}

/**
 * What the HealthKit types say before any sport is compared: a stored workout
 * an earlier app build sent without its type learns it from an entry that
 * has it, and an entry without one learns it from the export's stored copy.
 */
async function settleHealthKitTypes(
  userId: string,
  prepared: readonly PreparedWorkout[],
): Promise<void> {
  await typeStoredAppWorkouts(
    prisma,
    userId,
    prepared.flatMap(({ row }) => {
      const activityType = hkActivityTypeOf(row.metadata);
      return activityType &&
        row.externalId &&
        isHealthKitWorkout({ source: row.source ?? "", ...row })
        ? [{ externalId: row.externalId, activityType }]
        : [];
    }),
  );
  await adoptExportTypes(
    prisma,
    userId,
    prepared.map((p) => p.row),
    AMBIGUOUS_APP_SPORTS,
  );
}

/** The workout is settled as ever; its answer says what it was stored without. */
function nameOmittedParts(
  results: readonly EntryResult[],
  omittedParts: OmittedParts | undefined,
): void {
  if (!omittedParts || omittedParts.size === 0) return;
  for (const [index, parts] of omittedParts) {
    const result = results[index];
    if (result && result.status !== "skipped") {
      // A change the database refused is named before a part left out.
      const { reason } = result;
      Object.assign(result, omittedAnswer(parts), reason && { reason });
    }
  }
  annotate({ meta: { parts_omitted: omittedParts.size } });
}

/**
 * Pick, plan and write these entries, their answers going into `results`.
 *
 * An entry dropped for a twin of the batch is only a duplicate while that
 * twin is stored. When the database refused the twin (`unwritable`), the
 * dropped entries are settled again without it.
 */
async function settleEntries(
  input: WorkoutBatchInput,
  entries: readonly PreparedWorkout[],
  results: EntryResult[],
): Promise<{ written: WriteOutcome; duplicates: number }> {
  const { userId } = input;
  const priorityJson = input.sourcePriorityJson ?? null;
  // Write-time cross-source dedup through the one workout clustering the
  // reads use (see `batchWorkoutTwins`): one logical workout from two
  // sources in one batch, or one HealthKit session re-sent under a new id,
  // lands once. Rows hidden here surface to the client as `duplicate`, so the
  // sync cursor advances past them like the externalId case below.
  const twinOf = await batchWorkoutTwins(userId, entries, priorityJson);
  for (const index of twinOf.keys()) {
    results[index] = { index, status: "duplicate" };
  }
  handOverParts(entries, twinOf);
  const survivors = entries.filter((p) => !twinOf.has(p.index));
  if (survivors.length === 0)
    return { written: NOTHING_WRITTEN, duplicates: 0 };

  const plan = await planWorkoutWrites(userId, survivors, results);
  if (input.twins === "adopt") {
    await adoptStoredTwins(userId, plan, results, priorityJson);
  }
  if (input.enrichOnly) {
    for (const p of plan.toInsert) {
      results[p.index] = {
        index: p.index,
        status: "skipped",
        reason: NO_STORED_WORKOUT_REASON,
      };
    }
    plan.toInsert = [];
  }
  const written = await writeWorkoutPlan(userId, plan, results);
  const duplicates = twinOf.size + plan.duplicates + written.duplicates;

  const orphans = entries.filter((p) => {
    const kept = results[twinOf.get(p.index) ?? -1];
    return kept?.status === "skipped" && kept.reason === UNWRITABLE_REASON;
  });
  if (orphans.length === 0) return { written, duplicates };
  const again = await settleEntries(input, orphans, results);
  return {
    written: {
      insertedCount: written.insertedCount + again.written.insertedCount,
      enrichedCount: written.enrichedCount + again.written.enrichedCount,
      updatedCount: written.updatedCount + again.written.updatedCount,
      duplicates: written.duplicates + again.written.duplicates,
      insertedIdByIndex: new Map([
        ...written.insertedIdByIndex,
        ...again.written.insertedIdByIndex,
      ]),
      overwrittenIdByIndex: new Map([
        ...written.overwrittenIdByIndex,
        ...again.written.overwrittenIdByIndex,
      ]),
      foldedExportIndices: new Set([
        ...written.foldedExportIndices,
        ...again.written.foldedExportIndices,
      ]),
    },
    duplicates: duplicates - orphans.length + again.duplicates,
  };
}

async function ingestBatch(
  input: WorkoutBatchInput,
): Promise<WorkoutBatchResult> {
  const { userId, workouts, keepRoutes } = input;
  const {
    prepared: preparedAll,
    results,
    unstableShapes,
  } = prepareWorkouts(input);
  const auditAction = input.auditAction ?? "workout.batch.ingest";

  if (unstableShapes.length > 0) {
    annotate({
      meta: unstableExternalIdMeta("workout.batch", unstableShapes),
    });
  }

  // A workout the person deleted in HealthLog stays deleted: its entry is
  // refused before anything else looks at it. One deleted at the source
  // left no tombstone and may come back, and a file the person imports
  // lifts the deletion (`tombstone-repost.ts`).
  const { kept: live, deleted } = await withoutDeletedWorkouts(
    userId,
    preparedAll,
    (p) =>
      p.dedupKey
        ? {
            source: p.dedupKey.source as MeasurementSource,
            externalId: p.dedupKey.externalId,
            session: {
              sportType: p.row.sportType,
              startedAt: new Date(p.row.startedAt),
              durationSec: p.row.durationSec,
            },
          }
        : null,
    undefined,
    input.origin ?? "sync",
  );
  for (const p of deleted) {
    results[p.index] = {
      index: p.index,
      status: "skipped",
      reason: WORKOUT_DELETED_IN_HEALTHLOG_REASON,
    };
  }
  const prepared = live;
  await settleHealthKitTypes(userId, prepared);
  const { written, duplicates: duplicateCount } = await settleEntries(
    input,
    prepared,
    results,
  );
  const { insertedCount, enrichedCount, updatedCount } = written;

  await sayWhetherStored(userId, prepared, results);
  nameOmittedParts(results, input.omittedParts);

  const skipped = results
    .filter((r) => r.status === "skipped")
    .map((r) => ({ index: r.index, reason: r.reason ?? "unknown" }));
  const refusals = refusalFigures(input.caller, skipped);

  await auditLog(auditAction, {
    userId,
    ipAddress: input.ipAddress,
    details: {
      processed: workouts.length,
      inserted: insertedCount,
      duplicates: duplicateCount,
      enriched: enrichedCount,
      updated: updatedCount,
      skipped: skipped.length,
      ...refusals,
    },
  });

  // Kick off PR detection for this user. Suppress push notifications for
  // historical-backfill batches so a multi-year HKWorkout import doesn't
  // fire hundreds of pushes during initial sync. The detector also scans
  // Measurement history on the same pass, so a workout-only batch still
  // surfaces measurement-side PRs the user may have racked up since the
  // last detection.
  if (insertedCount > 0 || duplicateCount > 0) {
    const silent = workouts.length > PR_DETECTION_SILENT_THRESHOLD;
    try {
      await enqueuePrDetection(userId, { silent });
      // Telemetry, not an audit event: it rides the wide event.
      annotate({
        meta: { pr_detection_enqueued: true, pr_detection_silent: silent },
      });
    } catch (err) {
      annotate({
        action: { name: "personal_records.detection_enqueue_failed" },
        meta: { error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  // Counts only. The series itself never reaches a wide event.
  annotate({
    action: { name: auditAction },
    meta: {
      processed: workouts.length,
      inserted: insertedCount,
      duplicates: duplicateCount,
      enriched: enrichedCount,
      updated: updatedCount,
      skipped: skipped.length,
      ...refusals,
      // HealthKit workouts that took over an export row of their session.
      export_rows_folded: written.foldedExportIndices.size,
      // Tracks the body carried but the opt-in told us not to keep.
      routes_dropped: keepRoutes
        ? 0
        : workouts.filter((w) => w.route != null).length,
    },
  });

  // Bust per-user analytics + achievements + workouts caches when at least
  // one row landed. Workouts ride on the measurements bucket because
  // achievements / analytics also touch workout-derived metrics. An
  // enrichment changes what the workout reads as — the detail seam gains
  // its curve, the list gains its glyph — so it busts the cache too, even
  // though no workout row was written.
  if (insertedCount > 0 || enrichedCount > 0 || updatedCount > 0) {
    invalidateUserMeasurements(userId);
  }

  if (insertedCount > 0 || written.overwrittenIdByIndex.size > 0) {
    // One arrival per exact INSERT ... RETURNING winner. Historical rows still
    // stop at the shared salience classifier before any queue work.
    // An enrichment raises none: the workout arrived when it was stored.
    // A hand-entered workout whose edit landed raises one again, so its
    // paragraph (dropped with the old values) is written from the new ones.
    fireAndForget(
      () =>
        emitWorkoutArrivals(
          userId,
          prepared,
          new Map([
            ...[...written.insertedIdByIndex].filter(
              ([index]) => !written.foldedExportIndices.has(index),
            ),
            ...written.overwrittenIdByIndex,
          ]),
        ),
      { action: "arrival.emit" },
    );
  }

  return {
    processed: workouts.length,
    inserted: insertedCount,
    duplicates: duplicateCount,
    skipped,
    entries: results,
  };
}

/**
 * Emit one data arrival per workout this batch actually inserted, and per
 * hand-entered workout whose edit it actually wrote.
 *
 * `createManyAndReturn` gives the transaction the exact inserted ids. The
 * index-keyed map avoids a second lookup and keeps equal external ids from
 * different sources attached to their own workout.
 *
 * Fully best-effort — every failure path returns quietly. A reaction is never
 * worth failing an ingest that already succeeded.
 */
async function emitWorkoutArrivals(
  userId: string,
  prepared: ReadonlyArray<{
    index: number;
    row: Prisma.WorkoutCreateManyInput;
  }>,
  insertedIdByIndex: ReadonlyMap<number, string>,
): Promise<void> {
  for (const p of prepared) {
    const refId = insertedIdByIndex.get(p.index);
    if (!refId) continue;
    const startedAt =
      p.row.startedAt instanceof Date
        ? p.row.startedAt
        : new Date(p.row.startedAt as string);
    if (Number.isNaN(startedAt.getTime())) continue;
    await emitDataArrival({
      userId,
      kind: "workout",
      newestSampleAt: startedAt,
      insertedCount: 1,
      refId,
      source: "batch",
    });
  }
}
