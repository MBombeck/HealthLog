import { parseScheduleRecurrence } from "@/lib/medication-schedule";

/** Whether a plan's dose windows are measured in minutes or in days. */
export type CadenceFamily = "daily" | "weekly";

const RRULE_DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** True when two of the weekdays (0 = Sunday) follow one another. */
function hasNeighbours(days: readonly number[], intervalWeeks: number) {
  return days.some(
    (d) =>
      days.includes(d + 1) ||
      (d === 6 && intervalWeeks === 1 && days.includes(0)),
  );
}

/**
 * The family read off a plan's fields alone. The band minter measures the
 * real gap between two doses and falls back to this when there are too few
 * to measure; a reader that mints no bands (the auto-miss pass, the default
 * band of a dose weeks ahead, the wizard's hint) reads it here, so no surface
 * keeps a rule of its own. Client-safe.
 */
export function fieldShapeFamily(schedule: {
  rollingIntervalDays?: number | null;
  rrule?: string | null;
  daysOfWeek?: string | null;
}): CadenceFamily {
  if ((schedule.rollingIntervalDays ?? 0) >= 2) return "weekly";
  const rrule = schedule.rrule;
  if (rrule) {
    const interval = Number(/INTERVAL=(\d+)/i.exec(rrule)?.[1] ?? 1);
    if (/FREQ=WEEKLY/i.test(rrule)) {
      const days = (/BYDAY=([^;]+)/i.exec(rrule)?.[1] ?? "")
        .split(",")
        .map((d) => RRULE_DAYS.indexOf(d.trim().toUpperCase()))
        .filter((d) => d >= 0);
      return hasNeighbours(days, interval) ? "daily" : "weekly";
    }
    return /FREQ=(MONTHLY|YEARLY)/i.test(rrule) ||
      (/FREQ=DAILY/i.test(rrule) && interval >= 2)
      ? "weekly"
      : "daily";
  }
  // Weekdays without a rule: rows from before the rules.
  const { daysOfWeek: days, intervalWeeks } = parseScheduleRecurrence(
    schedule.daysOfWeek ?? null,
  );
  return days.length > 0 && !hasNeighbours(days, intervalWeeks)
    ? "weekly"
    : "daily";
}
