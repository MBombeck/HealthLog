/**
 * The first day of the week: the one resolver every week-based view and
 * aggregation reads (#1809).
 *
 * The account stores a preference (`users.week_start`):
 *   - MONDAY, SATURDAY, SUNDAY pin the first day for everything: calendars,
 *     heatmaps, date pickers, weekday pickers, week buckets in charts and
 *     reads, weekly averages, the activity calendar, insights and the Coach.
 *   - AUTO follows the region the reader's language setting names ("en-US"
 *     Sunday, "en-GB" Monday, `weekStartFor`). In the browser that is
 *     `navigator.languages`; on the server, which cannot see the browser and
 *     must give a worker the same answer as a request, no region is known,
 *     so AUTO there is Monday: weekly numbers keep ISO weeks.
 *
 * Callers never compute a week start themselves. In the browser, grids and
 * pickers read `useWeekStart()` (AUTO follows the browser region) and week
 * buckets read `useWeekBucketStart()` (AUTO is Monday, the server's answer),
 * so a week folded in the browser and one read from the server agree. The
 * server reads `loadUserWeekStart(userId)`. All of them end here.
 * `week-start-hardcode-guard.test.ts` fails on new code that hard-codes a
 * Monday (`(day + 6) % 7`, `date_trunc('week', …)`, ISO week keys).
 *
 * Weekdays are ISO numbered: 1 = Monday … 7 = Sunday.
 */

import { type IsoWeekday, weekStartForTags } from "@/lib/i18n/weekdays";
import { shiftDateKey, weekdayOfDateKey } from "@/lib/tz/format";

export type { IsoWeekday } from "@/lib/i18n/weekdays";

export const WEEK_START_PREFERENCES = [
  "AUTO",
  "MONDAY",
  "SATURDAY",
  "SUNDAY",
] as const;

export type WeekStartPreference = (typeof WEEK_START_PREFERENCES)[number];

/**
 * Option order for the setting. AUTO has its own label; a pinned day is
 * named by `weekdayName` in the UI language, never by a hand-kept string.
 */
export const WEEK_START_OPTIONS: ReadonlyArray<{
  value: WeekStartPreference;
  day: IsoWeekday | null;
}> = [
  { value: "AUTO", day: null },
  { value: "MONDAY", day: 1 },
  { value: "SATURDAY", day: 6 },
  { value: "SUNDAY", day: 7 },
];

const PINNED: Record<Exclude<WeekStartPreference, "AUTO">, IsoWeekday> = {
  MONDAY: 1,
  SATURDAY: 6,
  SUNDAY: 7,
};

export function isWeekStartPreference(
  value: unknown,
): value is WeekStartPreference {
  return (
    typeof value === "string" &&
    (WEEK_START_PREFERENCES as readonly string[]).includes(value)
  );
}

/**
 * The first day of the week for a preference. `regionTags` are the BCP-47
 * tags whose region AUTO follows (the browser's `navigator.languages`); the
 * server passes none, so AUTO resolves to Monday there.
 */
export function resolveWeekStart(
  preference: WeekStartPreference | null | undefined,
  regionTags: readonly string[] = [],
): IsoWeekday {
  if (preference && preference !== "AUTO") return PINNED[preference];
  return weekStartForTags(regionTags);
}

/**
 * Days to add to a date so that the week starting on `firstDay` lines up
 * with an ISO (Monday) week: 0 for Monday, 1 for Sunday, 2 for Saturday.
 * `date_trunc('week', d + shift) - shift` is then the start of the week that
 * holds `d`, and the ISO week of `d + shift` names it.
 */
export function weekShiftDays(firstDay: IsoWeekday): number {
  return (8 - firstDay) % 7;
}

/** `YYYY-MM-DD` of the first day of the week that holds `dayKey`. */
export function weekStartOfDateKey(
  dayKey: string,
  firstDay: IsoWeekday,
): string {
  // weekdayOfDateKey: 0 = Sunday … 6 = Saturday; firstDay % 7 on that scale.
  const back = (weekdayOfDateKey(dayKey) - (firstDay % 7) + 7) % 7;
  return shiftDateKey(dayKey, -back);
}

const DAY_MS = 86_400_000;

/**
 * UTC midnight of the first day of the week that holds `day`, read on the
 * UTC calendar (`day` is a UTC midnight, a wall-clock day carried as UTC).
 */
export function weekStartOfUtcDay(day: Date, firstDay: IsoWeekday): Date {
  const start = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate(),
  );
  const back = (day.getUTCDay() - (firstDay % 7) + 7) % 7;
  return new Date(start - back * DAY_MS);
}

/**
 * A week key `YYYY-Www` for the week that holds `dayKey`. With a Monday
 * start it is the ISO 8601 week; with another start it is the ISO week of
 * the Monday the week is aligned to, so keys still sort and parse the same
 * way. `weekStartOfWeekKey` turns one back into the first day.
 */
export function weekKeyOfDateKey(dayKey: string, firstDay: IsoWeekday): string {
  const [y, m, d] = shiftDateKey(dayKey, weekShiftDays(firstDay))
    .split("-")
    .map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  const dayNum = at.getUTCDay() || 7;
  at.setUTCDate(at.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(at.getUTCFullYear(), 0, 1);
  const weekNo = Math.ceil(((at.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${at.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

/** First day (`YYYY-MM-DD`) of a `weekKeyOfDateKey` key, or null. */
export function weekStartOfWeekKey(
  weekKey: string,
  firstDay: IsoWeekday,
): string | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  // ISO week 1 holds 4 January.
  const jan4 = `${year}-01-04`;
  const monday = shiftDateKey(weekStartOfDateKey(jan4, 1), (week - 1) * 7);
  return shiftDateKey(monday, -weekShiftDays(firstDay));
}

/**
 * The SQL expression for the start of the week that holds `dayExpr` (a
 * `timestamp` or `date` expression). `firstDay` is a closed 1–7 value, so the
 * spliced interval is a whitelisted integer, never input.
 */
export function sqlWeekStart(dayExpr: string, firstDay: IsoWeekday): string {
  const shift = weekShiftDays(firstDay);
  if (!Number.isInteger(shift) || shift < 0 || shift > 6) {
    throw new Error(`weekShiftDays out of range: ${shift}`);
  }
  if (shift === 0) return `date_trunc('week', ${dayExpr})`;
  return `(date_trunc('week', ${dayExpr} + interval '${shift} days') - interval '${shift} days')`;
}

/**
 * The SQL start of a week, month or year bucket holding `dayExpr`: weeks from
 * `firstDay` (`sqlWeekStart`), months and years by `date_trunc`. Closed
 * values only, so the result is safe to splice.
 */
export function sqlBucketStart(
  granularity: "WEEK" | "MONTH" | "YEAR",
  dayExpr: string,
  firstDay: IsoWeekday,
): string {
  if (granularity === "WEEK") return sqlWeekStart(dayExpr, firstDay);
  return `date_trunc('${granularity === "MONTH" ? "month" : "year"}', ${dayExpr})`;
}
