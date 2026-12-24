/**
 * Where one Health Connect batch spends its time, for the
 * `health_connect.batch` wide event (`meta.timings_ms`). A fixed set of
 * stages, every one present, so a dashboard can read the same keys from
 * every line.
 */

/** The stages of one batch, in the order they run. */
const HC_BATCH_STAGES = [
  "records",
  "meals",
  "cycle",
  "cycleDetails",
  "heights",
  "workouts",
  "aggregates",
  "deletes",
  "dayTotals",
  "rollup",
] as const;
type HcBatchStage = (typeof HC_BATCH_STAGES)[number];

/** What one batch cost. */
export interface HcBatchStats {
  /** Milliseconds per stage, every stage present. */
  timingsMs: Record<HcBatchStage, number>;
  /** Measurement rows inserted, updated or removed. */
  rowsWritten: number;
  /** Distinct `(type, local day)` buckets those rows touched. */
  typeDaysTouched: number;
}

/** Adds the wall time of each stage a batch runs. */
export class StageTimer {
  readonly timings = Object.fromEntries(
    HC_BATCH_STAGES.map((stage) => [stage, 0]),
  ) as Record<HcBatchStage, number>;

  async time<T>(stage: HcBatchStage, work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      return await work();
    } finally {
      this.timings[stage] += Math.round(performance.now() - started);
    }
  }
}
