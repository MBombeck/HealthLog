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
 * Where a report's window ends when `end` was asked for: there, or now when
 * that lies ahead. A report describes what happened, so the days still to
 * come are no part of it: they would count as missed doses, thin out the
 * workouts per week and list a medication that has not started. Every place
 * that turns a stored or requested end into a window asks this.
 */
export function pastReportEnd(end: Date, now: Date): Date {
  return end.getTime() > now.getTime() ? now : end;
}
