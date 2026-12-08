/**
 * The `rollup-recompute` queue: its name and concurrency, the payload a job
 * carries, the bucket spans a job must cover whole, and the one enqueue.
 * Split out of `measurement-rollups.ts`, which folds the buckets; this is
 * how a fold that does not run inline gets to the worker.
 */
import { enqueueWhenBossReady } from "@/lib/jobs/boss-ready";
import { utcBucketEnd, utcBucketStart } from "@/lib/rollups/measurement-read";
import type {
  MeasurementType,
  RollupGranularity,
} from "@/generated/prisma/client";

/** pg-boss queue name. */
export const ROLLUP_RECOMPUTE_QUEUE = "rollup-recompute";

/** Worker concurrency cap — recomputes are read-heavy on Postgres. */
export const ROLLUP_RECOMPUTE_CONCURRENCY = 2;

/**
 * Payload `boss.send` carries onto the `rollup-recompute` queue. The
 * worker hands the values straight to `recomputeUserRollups`.
 */
export interface RollupRecomputePayload {
  userId: string;
  type: MeasurementType;
  granularity: RollupGranularity;
  /** ISO-8601 string — the worker parses through `new Date(value)`. */
  from: string;
  /** ISO-8601 string — the worker parses through `new Date(value)`. */
  to: string;
  /** Wall-clock kick-off for debugging only. */
  enqueuedAt: string;
  /**
   * Mark the user's measurement read caches stale from `from` once the
   * buckets are refolded: set on a DAY job a request left to the queue
   * (`enqueueBucketsForKeys`), whose readers would otherwise keep what they
   * built from the old buckets until their TTL.
   */
  invalidate?: true;
}

/**
 * Span of the bucket containing `measuredAt` at the given granularity.
 * Postgres `date_trunc` is the canonical truncator; we mirror its
 * Monday-anchored ISO week and calendar-month / calendar-year
 * semantics in JS so the worker re-aggregation queries select the
 * same set of rows the read-side `date_trunc` would group on.
 *
 * Exported for callers that enqueue their own `enqueueRollupRecompute`
 * (the dense-tier hourly rebuild) — a recompute over a PARTIAL bucket
 * span would replace the full bucket with a partial aggregate, so every
 * enqueue must cover the whole span this helper resolves.
 */
export function bucketSpan(
  measuredAt: Date,
  granularity: RollupGranularity,
): { from: Date; to: Date } {
  return {
    from: utcBucketStart(measuredAt, granularity),
    to: utcBucketEnd(measuredAt, granularity),
  };
}

/**
 * The coarse buckets the touched days fall in, merged per type into runs of
 * adjacent buckets: one recompute job per run, each covering whole buckets.
 */
export function bucketRuns(
  keys: Array<{ type: MeasurementType; measuredAt: Date }>,
  granularity: RollupGranularity,
): Array<{ type: MeasurementType; from: Date; to: Date }> {
  const spans = new Map<
    string,
    { type: MeasurementType; from: Date; to: Date }
  >();
  for (const k of keys) {
    const span = bucketSpan(k.measuredAt, granularity);
    spans.set(`${k.type}|${span.from.getTime()}`, { type: k.type, ...span });
  }
  const sorted = [...spans.values()].sort((a, b) =>
    a.type !== b.type
      ? a.type < b.type
        ? -1
        : 1
      : a.from.getTime() - b.from.getTime(),
  );
  const runs: Array<{ type: MeasurementType; from: Date; to: Date }> = [];
  for (const span of sorted) {
    const last = runs[runs.length - 1];
    if (
      last &&
      last.type === span.type &&
      last.to.getTime() === span.from.getTime()
    ) {
      last.to = span.to;
    } else {
      runs.push({ ...span });
    }
  }
  return runs;
}

/**
 * Best-effort pg-boss enqueue. A write that lands while the process is still
 * bringing its boss up is sent once the boss is bound (`enqueueWhenBossReady`)
 * instead of being dropped; with no boss coming at all (a context without
 * the worker, typically the test suite) it is a silent no-op. The
 * reader-side fall-through still produces fresh data on a cache miss, so a
 * missed enqueue is at most a one-read cost rather than a correctness bug.
 */
export async function enqueueRollupRecompute(input: {
  userId: string;
  type: MeasurementType;
  granularity: RollupGranularity;
  from: Date;
  to: Date;
  invalidate?: true;
}): Promise<void> {
  const payload: RollupRecomputePayload = {
    userId: input.userId,
    type: input.type,
    granularity: input.granularity,
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    enqueuedAt: new Date().toISOString(),
    ...(input.invalidate ? { invalidate: true as const } : {}),
  };
  await enqueueWhenBossReady("rollup-recompute", (boss) =>
    boss.send(ROLLUP_RECOMPUTE_QUEUE, payload, {
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      // Coalesce duplicate enqueues for the same bucket key — multiple
      // measurements landing on the same day shouldn't each spawn a
      // separate worker run. The singleton key uses bucket-start so
      // two writes inside the same week share one queued job.
      //
      // The key only does that because the queue carries the `short` policy
      // (see `reminder/register-rollup.ts`); under pg-boss's default `standard`
      // policy nothing indexes `singleton_key` and this key coalesced nothing,
      // which is how a large sync came to fan out thousands of jobs re-deriving
      // byte-identical rows. `short` collapses sends only while an identical job
      // is still QUEUED — safe here precisely because the handler re-reads the
      // bucket's live rows when it starts, so the queued job still sees writes
      // that land after it was enqueued.
      //
      // A job covering a run of several buckets (`recomputeBucketsForKeys`)
      // carries its end in the key too: under the bare start it would collapse
      // into a queued single-bucket job and the rest of the run would be lost.
      singletonKey:
        `${input.userId}|${input.type}|${input.granularity}|${input.from.toISOString()}` +
        (bucketSpan(input.from, input.granularity).to.getTime() ===
        input.to.getTime()
          ? ""
          : `|${input.to.toISOString()}`),
    }),
  );
}
