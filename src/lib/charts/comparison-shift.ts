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
 * Shift a daily-aggregated series forward by the comparison span so
 * each prior-period point lines up with its current-period sibling on
 * the same visible x-axis position. The shift adds days, never
 * subtracts: a "last month" shift on a Jan 15 prior-period point lands
 * the resulting overlay row at Feb 14, directly under the current Feb
 * 14 reading where the user expects to see the comparison.
 */
export function shiftDailySeriesForward<T extends { timestamp: number }>(
  rows: T[],
  shift: ComparisonShift,
): T[] {
  const days = COMPARISON_SHIFT_DAYS[shift];
  return rows.map((row) => ({
    ...row,
    timestamp: row.timestamp + days * MS_PER_DAY,
  }));
}

/**
 * The prior period's values keyed by the timestamp of the visible point each
 * belongs under. Daily points match their shifted day. Weeks match the
 * shifted days folded into the same weeks, so a week is compared with the
 * mean of the shifted week and not with its Monday alone. Months match month
 * by calendar: 30 or 365 days after the 1st is not always the 1st, and a
 * month-start row pushed by days fell into the month before its own.
 */
export function priorPeriodByPoint(
  rows: ReadonlyArray<BucketInputPoint & { timestamp: number }>,
  shift: ComparisonShift,
  bucket: ChartBucketType,
): Map<number, Record<string, number | undefined>> {
  if (bucket === "month") {
    return new Map(
      bucketTimeSeries([...rows], { bucket }).points.map((point) => {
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
  const shifted = shiftDailySeriesForward([...rows], shift);
  return new Map(
    (bucket === "day"
      ? shifted
      : bucketTimeSeries(shifted, { bucket }).points
    ).map((row) => [row.timestamp, row.values]),
  );
}
