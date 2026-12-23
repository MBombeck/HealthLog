/**
 * An explicit date range of the rich reads, as calendar days.
 *
 * It covers whole days: the dates its two instants state, both included,
 * wherever the range lies (`readDayRange`). The figures are those days' own;
 * only the points of a changepoint scan over more than a year are folded into
 * weeks or months, and the granularity is reported on the result.
 */
import { shiftDateKey } from "@/lib/tz/format";
import { dayKeyAsUtcMidnight, statedDateKey } from "@/lib/tz/date-only";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DateRange {
  /** ISO-8601 instant stating the first day. */
  from: string;
  /** ISO-8601 instant stating the last day. */
  to: string;
}

export interface RangeDays {
  fromKey: string;
  toKey: string;
}

/**
 * The calendar days an explicit `{from,to}` range states, both included.
 * Returns `null` for a missing, unparseable, or inverted range so the caller
 * falls back to the trailing-window path rather than reading a nonsense span.
 */
export function resolveRangeDays(
  range: DateRange | undefined,
): RangeDays | null {
  if (!range) return null;
  const fromKey = statedDateKey(range.from);
  const toKey = statedDateKey(range.to);
  if (!fromKey || !toKey || toKey < fromKey) return null;
  return { fromKey, toKey };
}

/**
 * What was read of a range, from the start read (sleep keeps its latest year)
 * to the end of its last day.
 */
export function rangeRead(
  { fromKey, toKey }: RangeDays,
  readFromMs?: number,
): { windowDays: number; from: string; to: string } {
  const from = readFromMs ?? dayKeyAsUtcMidnight(fromKey).getTime();
  const end = dayKeyAsUtcMidnight(shiftDateKey(toKey, 1)).getTime();
  return {
    windowDays: Math.round((end - from) / DAY_MS),
    from: new Date(from).toISOString(),
    to: new Date(end - 1).toISOString(),
  };
}
