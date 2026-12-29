/**
 * The prior-period overlay: last month's or last year's values laid under the
 * current period's points.
 *
 * Every chart row stands on a calendar day encoded in UTC (noon of the day,
 * or UTC midnight of a week's or month's first day), so moving it is plain
 * day arithmetic and never crosses a DST boundary. Pure and deterministic.
 */
import {
  bucketTimeSeries,
  type BucketInputPoint,
  type ChartBucketType,
} from "./bucket-time-series";
import type { IsoWeekday } from "@/lib/week-start";

export type ComparisonShift = "lastMonth" | "lastYear";

/** Days the shift moves the prior period forward by. */
export const COMPARISON_SHIFT_DAYS: Record<ComparisonShift, number> = {
  lastMonth: 30,
  lastYear: 365,
};

/** Months the shift moves a monthly point forward by. */
const COMPARISON_SHIFT_MONTHS: Record<ComparisonShift, number> = {
  lastMonth: 1,
  lastYear: 12,
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The prior period's values keyed by the timestamp of the visible point each
 * belongs under. Daily points match their shifted day. Weeks match the
 * shifted days folded into the same weeks, so a week is compared with the
 * mean of the shifted week and not with its first day alone. Months match month
 * by calendar: 30 or 365 days after the 1st is not always the 1st, and a
 * month-start row pushed by days fell into the month before its own.
 */
export function priorPeriodByPoint(
  rows: ReadonlyArray<BucketInputPoint & { timestamp: number }>,
  shift: ComparisonShift,
  bucket: ChartBucketType,
  weekStart: IsoWeekday,
): Map<number, Record<string, number | undefined>> {
  if (bucket === "month") {
    return new Map(
      bucketTimeSeries([...rows], { bucket, weekStart }).points.map((point) => {
        const start = new Date(point.timestamp);
        return [
          Date.UTC(
            start.getUTCFullYear(),
            start.getUTCMonth() + COMPARISON_SHIFT_MONTHS[shift],
            1,
          ),
          point.values,
        ];
      }),
    );
  }
  const shifted = rows.map((row) => ({
    ...row,
    timestamp: row.timestamp + COMPARISON_SHIFT_DAYS[shift] * MS_PER_DAY,
  }));
  return new Map(
    (bucket === "day"
      ? shifted
      : bucketTimeSeries(shifted, { bucket, weekStart }).points
    ).map((row) => [row.timestamp, row.values]),
  );
}
