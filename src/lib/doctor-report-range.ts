import { getUserTodayBounds } from "@/lib/tz/local-day";

/**
 * The longest window a health report covers, in days, inclusive of both end
 * days. The export clamps a longer range to the last this many days ending
 * on its end (`normaliseDateRange`), and the window offered before a booked
 * visit is capped at it (`resolvePreparation`), so the visit card never
 * promises a report the export will not produce.
 *
 * Client-safe: no server import.
 */
export const REPORT_MAX_RANGE_DAYS = 730;

/**
 * Where a report's window ends when `range` was asked for: at its own end, or
 * now when that lies ahead. A report describes what happened, so the days
 * still to come are no part of it: they would thin out the workouts per week
 * and list a medication that has not started. A window that also starts ahead
 * is left alone; it holds nothing yet, and any other window would be a report
 * nobody asked for. Every place that turns a stored or requested end into a
 * window asks this; the collector then reads the last day to its end
 * (`lastDayEnd`).
 */
export function pastReportEnd(
  range: { start: Date; end: Date },
  now: Date,
): Date {
  return range.end > now && range.start <= now ? now : range.end;
}

/**
 * How far a report reads when its last day is today: to the end of that day.
 * The report names the day, and part of what is recorded for it is stamped
 * later than now: a lab value entered with a date only stands at noon UTC, a
 * dose taken early at its slot. A window that ends on any other day ends
 * where it was asked to.
 */
export function lastDayEnd(end: Date, now: Date, timeZone: string): Date {
  const today = getUserTodayBounds(now, timeZone);
  return end >= today.start && end <= today.end ? today.end : end;
}
