/**
 * Period keys of the Coach result table: the day (`YYYY-MM-DD`), the first
 * day of the week under the account's week start, or the month (`YYYY-MM`)
 * a day falls in.
 */
import type { CoachResultGranularity } from "@/lib/ai/coach/types";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { shiftDateKey } from "@/lib/tz/format";
import { type IsoWeekday, weekStartOfDateKey } from "@/lib/week-start";

/** `YYYY-MM-DD` of a UTC-midnight bucket timestamp (a day label). */
export function dayKeyOfUtc(ms: number): string {
  return dateOnlyKey(new Date(ms));
}

export function monthKeyOf(dayKey: string): string {
  return dayKey.slice(0, 7);
}

export function periodKeyOf(
  dayKey: string,
  granularity: CoachResultGranularity,
  weekStart: IsoWeekday,
): string {
  if (granularity === "week") return weekStartOfDateKey(dayKey, weekStart);
  if (granularity === "month") return monthKeyOf(dayKey);
  return dayKey;
}

/** Every period key from `fromKey` to `toKey`, in order. */
export function periodKeys(
  fromKey: string,
  toKey: string,
  granularity: CoachResultGranularity,
  weekStart: IsoWeekday,
): string[] {
  const out: string[] = [];
  let cursor = fromKey;
  while (cursor <= toKey) {
    const key = periodKeyOf(cursor, granularity, weekStart);
    if (out[out.length - 1] !== key) out.push(key);
    cursor = shiftDateKey(cursor, 1);
  }
  return out;
}
