/**
 * The read side of the measurement rollup table: reading buckets for a
 * window, and the warm-up that refolds a stale trailing window before a
 * read. Split out of `measurement-rollups.ts`, which folds and writes the
 * buckets; nothing on the write path or in the job registry needs this.
 */
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  type CanonicalRollupBucket,
  collapseRollupRowsBySource,
  loadUserSourcePriority,
  readCanonicalRollupBuckets,
} from "@/lib/rollups/measurement-read";
import {
  recomputeUserRollups,
  ROLLUP_FOLD_WINDOW_MS,
  runRollupAggregate,
} from "@/lib/rollups/measurement-rollups";
import { startOfUtcDay } from "@/lib/tz/start-of-utc-day";
import type {
  MeasurementSource,
  MeasurementType,
  RollupGranularity,
} from "@/generated/prisma/client";

/**
 * Read rollup rows for `(userId, type, granularity)` in `[from, to)`.
 * Returns rows sorted ascending by `bucketStart`.
 *
 * Rows are stored per source. Every granularity is built from the DAY tier,
 * collapsed to the ladder-canonical source per DAY and then folded into the
 * requested bucket (`readCanonicalRollupBuckets`), so the return shape stays
 * one row per bucket and a coarse bucket counts every day it covers.
 * Pass `userPriorityJson` to avoid a per-call user lookup when the caller
 * already loaded it (e.g. a loop over many types); omit it to lazy-load.
 */
export async function readRollupBuckets(
  userId: string,
  type: MeasurementType,
  granularity: RollupGranularity,
  from: Date,
  to: Date,
  userPriorityJson?: unknown,
): Promise<
  Array<{
    bucketStart: Date;
    count: number;
    mean: number;
    minValue: number;
    maxValue: number;
    sd: number | null;
    slope: number | null;
    r2: number | null;
    computedAt: Date;
  }>
> {
  const rows = await readCanonicalRollupBuckets({
    userId,
    type,
    granularity,
    from,
    to,
    userPriorityJson,
  });
  return rows.map((r) => ({
    bucketStart: r.bucketStart,
    count: r.count,
    mean: r.mean,
    minValue: r.minValue,
    maxValue: r.maxValue,
    sd: r.sd,
    slope: r.slope,
    r2: r.r2,
    computedAt: r.computedAt,
  }));
}

/** What a window aggregate needs of one canonical DAY bucket. */
export type CanonicalDayBucket = Omit<
  CanonicalRollupBucket,
  "dayMean" | "sumX" | "sumXy" | "sumXx" | "sumYy" | "computedAt"
>;

/**
 * One type's canonical UTC days in `[from, to)`, however long ago they were.
 *
 * The tier keeps the last five years (`ROLLUP_FOLD_WINDOW_MS`). Older days are
 * folded here from the readings by the statement that writes the tier
 * (`runRollupAggregate`), so a day is the same figure on either side. The two
 * meet at the UTC midnight the tier starts at: a stray older bucket is not
 * read, and no day counts twice.
 */
export async function readCanonicalDays(opts: {
  userId: string;
  type: MeasurementType;
  from: Date;
  to: Date;
  now?: number;
}): Promise<CanonicalDayBucket[]> {
  const { userId, type, from, to } = opts;
  const tierStart = startOfUtcDay(
    new Date((opts.now ?? Date.now()) - ROLLUP_FOLD_WINDOW_MS),
  );
  const userPriorityJson = await loadUserSourcePriority(userId);
  const [older, tier] = await Promise.all([
    from < tierStart
      ? runRollupAggregate({
          userId,
          types: [type],
          granularity: "DAY",
          from,
          to: to < tierStart ? to : tierStart,
        })
      : [],
    to > tierStart
      ? readCanonicalRollupBuckets({
          userId,
          type,
          granularity: "DAY",
          from: from > tierStart ? from : tierStart,
          to,
          userPriorityJson,
        })
      : [],
  ]);
  const olderDays = collapseRollupRowsBySource(
    older.map((r) => ({
      bucketStart: r.bucket_start,
      source: r.source as MeasurementSource,
      count: Number(r.count),
      days: 1,
      mean: r.mean ?? 0,
      minValue: r.min_value ?? 0,
      maxValue: r.max_value ?? 0,
      sumValue: r.sum_value,
      sd: r.sd,
      slope: r.slope,
      r2: r.r2,
    })),
    type,
    userPriorityJson,
  ).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
  return [...olderDays, ...tier];
}

/**
 * Per-userId in-flight dedup. v1.4.37.1 fire-and-forgets the
 * `ensureUserRollupsFresh` call from the read path so a stale 90-day
 * recompute can no longer stall the response, but if a request DOES
 * end up awaiting a synchronous recompute (worker code path, future
 * caller without the fire-and-forget) and the same user has a cold
 * fan-out hitting analytics + comprehensive + summaries within the
 * same tick, the legacy shape would queue N parallel
 * `recomputeUserRollups` invocations against the same 90-day window.
 * The map below collapses those into one shared promise — every
 * caller after the first re-uses the in-flight resolution and only
 * one Postgres aggregate runs. Mirrors the `buildCoachSnapshot` dedup
 * pattern that lives one layer up. Cleared in `finally` so a slow
 * promise that eventually rejects does not poison the next request.
 */
const ensureUserRollupsFreshInFlight = new Map<
  string,
  Promise<{ recomputed: boolean }>
>();

/**
 * Cheap read-side warm-up. Called from the analytics + comprehensive
 * read paths so the rollup table stays current for downstream
 * consumers without each read paying the full live-aggregation cost
 * twice.
 *
 * Contract:
 *   - If the user has at least one DAY rollup row that is current
 *     (newest measurement ≤ newest rollup `computed_at`), this is a
 *     no-op.
 *   - Otherwise the function kicks off a `recomputeUserRollups` over
 *     the trailing 90-day window (the dashboard hot path) for the
 *     DAY granularity only. WEEK / MONTH / YEAR follow on the next
 *     write hook or the explicit backfill — we don't pay for them
 *     here.
 *   - Best-effort: thrown errors are swallowed so the read path
 *     never fails because of a populator hiccup.
 *   - v1.4.38: concurrent callers for the same `userId` share one
 *     in-flight promise so a cold fan-out can never queue N parallel
 *     `recomputeUserRollups` runs against the same 90-day window.
 */
export async function ensureUserRollupsFresh(
  userId: string,
): Promise<{ recomputed: boolean }> {
  // Share the in-flight promise across concurrent callers
  // for the same userId. The map is keyed on `userId` because the
  // helper has no other parameters; the next caller hits the
  // resolved promise as soon as it lands. We delete the slot in
  // `finally` so a slow rejected promise does not stay cached and
  // poison the next request.
  const existing = ensureUserRollupsFreshInFlight.get(userId);
  if (existing) return existing;
  const inflight = ensureUserRollupsFreshImpl(userId).finally(() => {
    ensureUserRollupsFreshInFlight.delete(userId);
  });
  ensureUserRollupsFreshInFlight.set(userId, inflight);
  return inflight;
}

/**
 * Test-only handle on the in-flight map. Mirrors the
 * `_resetTrustViolationWarningForTests` pattern in api-response.ts —
 * production code never calls this.
 */
export function _resetEnsureUserRollupsFreshInFlightForTests(): void {
  ensureUserRollupsFreshInFlight.clear();
}

async function ensureUserRollupsFreshImpl(
  userId: string,
): Promise<{ recomputed: boolean }> {
  try {
    // Single round-trip — the most-recent DAY rollup for the user
    // and the most-recent measurement updatedAt. If the rollup is
    // ahead of the measurement, we're done.
    const [newestRollup, newestMeasurement] = await Promise.all([
      prisma.measurementRollup.findFirst({
        where: { userId, granularity: "DAY" },
        orderBy: { computedAt: "desc" },
        select: { computedAt: true },
      }),
      // Deliberately NOT filtered to `deletedAt: null`: a soft-delete
      // bumps `updatedAt` on the tombstone, and that bump is exactly the
      // staleness signal — filtering tombstones out made a deletion
      // invisible to the probe and left the ghost aggregate "fresh".
      prisma.measurement.findFirst({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        select: { updatedAt: true, measuredAt: true },
      }),
    ]);

    if (!newestMeasurement) {
      // User has no measurements — rollups are trivially fresh.
      return { recomputed: false };
    }
    const watermark =
      newestMeasurement.updatedAt > newestMeasurement.measuredAt
        ? newestMeasurement.updatedAt
        : newestMeasurement.measuredAt;
    if (newestRollup && watermark <= newestRollup.computedAt) {
      return { recomputed: false };
    }

    // Stale — refresh the trailing 90-day DAY window. Synchronous so
    // the next read of `comprehensive` / `analytics` benefits even on
    // the first cold-mount fan-out. Bounded to DAY granularity so the
    // read path doesn't accidentally pay the WEEK / MONTH / YEAR
    // cost; those are handled by write hooks + the backfill script.
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    await recomputeUserRollups(userId, {
      granularities: ["DAY"],
      from: ninetyDaysAgo,
      to: new Date(),
    });
    return { recomputed: true };
  } catch (err) {
    // Best-effort — never block the read path on a populator failure.
    // Surface the failure so ops can spot a silent
    // populator regression. `annotate` is a no-op when there's no
    // request context (worker calls, tests); `console.error` carries
    // the same shape through the worker log pipeline so the regression
    // is visible regardless of caller surface.
    const message = err instanceof Error ? err.message : String(err);
    annotate({
      meta: {
        rollup_refresh_failed: true,
        rollup_refresh_error: message,
      },
    });
    console.error("[rollups] ensureUserRollupsFresh failed:", message);
    return { recomputed: false };
  }
}
