/**
 * The reporting period the export panel holds: one state that both the
 * controls and the request read, so the panel cannot show one period and send
 * another.
 *
 * Either one of the preset lengths, or a custom stretch of calendar days on
 * the record's own calendar. Everything that sets a custom one (the date
 * fields, the offer before a visit, a link into the panel, a saved length
 * that is no preset) goes through `customPeriod`, which ends it today at the
 * latest: a report has nothing to say about days still to come
 * (`pastReportEnd` is the server's half of that rule).
 *
 * Client-safe: no server import.
 */
import { REPORT_MAX_RANGE_DAYS } from "@/lib/doctor-report-range";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

export const PRESET_RANGES = [30, 90, 180, 365] as const;

export type ReportPeriod =
  | { kind: "preset"; days: number }
  /** `YYYY-MM-DD`, both inclusive; an end not chosen yet is empty. */
  | { kind: "custom"; from: string; to: string };

/** A custom period that ends today at the latest. */
export function customPeriod(
  from: string,
  to: string,
  today: string,
): ReportPeriod {
  const end = to > today ? today : to;
  return { kind: "custom", from: end && from > end ? end : from, to: end };
}

/**
 * The period a saved length stands for: the preset of that length, or the
 * last `days` days as a custom one. An export of a custom period saves its
 * length, which the select has no option for; it used to show the first
 * preset while the request carried the saved number. Both ends count, so the
 * first day is `days - 1` back and saving the result again keeps the length.
 */
export function periodFromSavedDays(days: number, today: string): ReportPeriod {
  return (PRESET_RANGES as readonly number[]).includes(days)
    ? { kind: "preset", days }
    : customPeriod(shiftDateKey(today, 1 - days), today, today);
}

/**
 * The first day a custom period may start on, given its end: a report covers
 * {@link REPORT_MAX_RANGE_DAYS} days, and the server cuts a longer request to
 * the last of them.
 */
export function earliestStart(period: ReportPeriod, today: string): string {
  const end = period.kind === "custom" && period.to ? period.to : today;
  return shiftDateKey(end, 1 - REPORT_MAX_RANGE_DAYS);
}

/**
 * The request's `range`, or null while a custom period lacks one of its ends:
 * there is no period to send then, and sending the last preset instead would
 * be a report nobody asked for.
 *
 * The picked days are the record's days: from the first instant of the first
 * to the last instant of the last, in its zone.
 */
export function periodRequest(
  period: ReportPeriod,
  timeZone: string,
): { days: number } | { startDate: string; endDate: string } | null {
  if (period.kind === "preset") return { days: period.days };
  if (!period.from || !period.to || period.from > period.to) return null;
  return {
    startDate: startOfLocalDayKey(period.from, timeZone).toISOString(),
    endDate: new Date(
      startOfLocalDayKey(shiftDateKey(period.to, 1), timeZone).getTime() - 1,
    ).toISOString(),
  };
}
