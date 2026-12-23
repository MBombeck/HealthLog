/**
 * Time-series bucketing for the health-chart visualisation.
 *
 * The dashboard charts default to daily points, but on a multi-year
 * range that produces hundreds or thousands of dots that the eye
 * cannot read. v1.4.6 introduces automatic aggregation so the user
 * still sees the trend without paying the rendering cost:
 *
 *   - range ≤ 90 days  → "day"   (no change, daily points)
 *   - range 91-730     → "week"  (ISO weekly mean per metric)
 *   - range > 730 days → "month" (calendar monthly mean)
 *
 * That span ladder is what the "All" tab uses. The fixed tabs name their
 * grain instead (`pickRangeBucket` in `range-grain.ts`): the 90-day tab is
 * weekly although its span never passes 90 days.
 *
 * The function is pure and string-stable: the bucket key for a given
 * timestamp depends only on the calendar week / month, never on the
 * input order, so the chart-data adapter can call it as part of its
 * memoised render path without surprise.
 */

export type ChartBucketType = "day" | "week" | "month";

export interface ChartBucketPoint {
  /** UTC midnight of the bucket's first calendar day, as unix ms. */
  timestamp: number;
  /**
   * The mean value per metric. Days/weeks/months without an
   * observation are skipped entirely — never reported as 0.
   */
  values: Record<string, number>;
  /** How many daily input points fed into this bucket per metric. */
  counts: Record<string, number>;
  /**
   * The plain sum, the smallest and the largest input per metric, for the
   * callers that fold a count (summed) or a spread (min of the minima, max of
   * the maxima) alongside the mean.
   */
  sums: Record<string, number>;
  mins: Record<string, number>;
  maxs: Record<string, number>;
}

export interface BucketedChartSeries {
  bucket: ChartBucketType;
  points: ChartBucketPoint[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** UTC midnight of the calendar day a point stands on. */
function dayStartUtc(ms: number): number {
  return Math.floor(ms / MS_PER_DAY) * MS_PER_DAY;
}

/** UTC midnight of the Monday of the ISO 8601 week holding that day. */
function isoWeekStartUtc(ms: number): number {
  const day = dayStartUtc(ms);
  return day - ((new Date(day).getUTCDay() + 6) % 7) * MS_PER_DAY;
}

/** UTC midnight of the 1st of the month holding that day. */
function monthStartUtc(ms: number): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

export interface BucketInputPoint {
  /**
   * The point's CALENDAR DAY, encoded in UTC (`dayKeyToTimestamp`'s noon, or
   * `dayKeyAsUtcMidnight`), as a Date or unix ms. Not an instant: cut a
   * reading's instant into its owner's day first.
   */
  timestamp: number | Date;
  /** Per-metric value map (same keys as the chart series). */
  values: Record<string, number | undefined>;
}

export interface BucketTimeSeriesOptions {
  /** The grain; a chart with range tabs takes it from `pickRangeBucket`. */
  bucket: ChartBucketType;
}

const BUCKET_START: Record<ChartBucketType, (ms: number) => number> = {
  day: dayStartUtc,
  week: isoWeekStartUtc,
  month: monthStartUtc,
};

/**
 * Bucket a daily-aggregated chart series into day/week/month groups.
 * Weeks use ISO 8601 (Monday start). There is no time zone to pass: the days
 * were cut in the person's zone before they got here, and reading their UTC
 * encoding in that zone a second time moved every noon-anchored day onto the
 * next one from UTC+12 on, a Sunday into the week after and the last of a
 * month into the month after. Empty buckets are skipped so a sparse user does
 * not get a flat zero baseline.
 */
export function bucketTimeSeries(
  points: BucketInputPoint[],
  { bucket }: BucketTimeSeriesOptions,
): BucketedChartSeries {
  const sorted = [...points].sort(
    (a, b) => toMs(a.timestamp) - toMs(b.timestamp),
  );
  return aggregate(sorted, bucket, (ts) => BUCKET_START[bucket](toMs(ts)));
}

function toMs(ts: number | Date): number {
  return typeof ts === "number" ? ts : ts.getTime();
}

function aggregate(
  points: BucketInputPoint[],
  bucket: ChartBucketType,
  bucketKey: (timestamp: number | Date) => number,
): BucketedChartSeries {
  const aggregates = new Map<
    number,
    {
      sums: Record<string, number>;
      counts: Record<string, number>;
      mins: Record<string, number>;
      maxs: Record<string, number>;
    }
  >();

  for (const point of points) {
    const key = bucketKey(point.timestamp);
    const slot = aggregates.get(key) ?? {
      sums: {},
      counts: {},
      mins: {},
      maxs: {},
    };
    for (const [metric, raw] of Object.entries(point.values)) {
      if (raw === undefined || !Number.isFinite(raw)) continue;
      slot.sums[metric] = (slot.sums[metric] ?? 0) + raw;
      slot.counts[metric] = (slot.counts[metric] ?? 0) + 1;
      slot.mins[metric] = Math.min(slot.mins[metric] ?? raw, raw);
      slot.maxs[metric] = Math.max(slot.maxs[metric] ?? raw, raw);
    }
    aggregates.set(key, slot);
  }

  const out: ChartBucketPoint[] = Array.from(aggregates.entries())
    .sort(([a], [b]) => a - b)
    .map(([timestamp, slot]) => {
      const values: Record<string, number> = {};
      const counts: Record<string, number> = {};
      const sums: Record<string, number> = {};
      const mins: Record<string, number> = {};
      const maxs: Record<string, number> = {};
      for (const [metric, sum] of Object.entries(slot.sums)) {
        const n = slot.counts[metric] ?? 0;
        if (n === 0) continue;
        values[metric] = sum / n;
        counts[metric] = n;
        sums[metric] = sum;
        mins[metric] = slot.mins[metric];
        maxs[metric] = slot.maxs[metric];
      }
      return { timestamp, values, counts, sums, mins, maxs };
    })
    .filter((p) => Object.keys(p.values).length > 0);

  return { bucket, points: out };
}
