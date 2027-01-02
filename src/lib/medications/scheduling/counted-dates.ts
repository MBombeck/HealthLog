/**
 * The dates of a plan counted from the last dose while one of its doses is
 * open. The open dose keeps the date it was missed on, and the plan waits for
 * it. It is due again on every date the plan would have had since: missed on
 * the 1st, the dose of every three days is taken at noon on the 4th.
 *
 * Without these dates that take was near no dose. Beside a second plan with a
 * dose open the same day nothing said which one was meant, so it was stored as
 * an extra dose, and the plan asked for the 1st for good.
 */
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import { wallClockInTz, zonedWallClockToUtc } from "@/lib/tz/wall-clock";

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

interface OpenDose {
  at: Date;
  /** The plan's rhythm. */
  days: number;
}

/** The date of the plan nearest to `instant`, the open dose's own at first. */
export function dateNearest(
  { at, days }: OpenDose,
  instant: Date,
  timeZone: string,
): Date {
  const steps = Math.round((+instant - +at) / (days * DAY_MS));
  if (steps <= 0) return at;
  const clock = wallClockInTz(at, timeZone);
  return zonedWallClockToUtc(
    { ...clock, day: clock.day + steps * days },
    timeZone,
  );
}

/** Whether `name` is the open dose by a later date of its plan. */
export function isLaterDateOf(
  dose: OpenDose,
  name: Date,
  timeZone: string,
): boolean {
  const date = dateNearest(dose, name, timeZone);
  return date > dose.at && Math.abs(+date - +name) < MINUTE_MS;
}

/** The calendar days from one instant to another, in the person's zone. */
export function daysBetween(from: Date, to: Date, timeZone: string): number {
  const day = (at: Date) => +dayKeyAsUtcMidnight(userDayKey(at, timeZone));
  return Math.round((day(to) - day(from)) / DAY_MS);
}

/**
 * Whether `name` lies between two dates of the plan, counted from the dose `at`.
 * No dose was ever due there: a picture from before, or a phone that counts from
 * the last take, gives the dose open since a change of the rhythm another date.
 */
export function isBetweenDates(
  { at, days }: OpenDose,
  name: Date,
  timeZone: string,
): boolean {
  return name > at && daysBetween(at, name, timeZone) % days !== 0;
}
