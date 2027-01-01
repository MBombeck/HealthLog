/**
 * The first date of a changed plan, asked for or left out.
 *
 * Wednesday's injection, and the plan put on Thursdays: tomorrow's date is the
 * dose just taken, and the next one is due on Thursday next week. Whatever kind
 * the plan was, and whether the take was early or late, its time decides.
 */
import {
  occurrencesBetween,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { userDayKey } from "@/lib/tz/format";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
/** How far apart the doses of a plan can be, and how far it is looked through. */
export const REACH_DAYS = 400;

/** How many days of the user's calendar lie between two instants. */
export const daysApart = (a: Date, b: Date, userTz: string): number =>
  Math.abs(
    Date.parse(userDayKey(a, userTz)) - Date.parse(userDayKey(b, userTz)),
  ) / DAY_MS;

/**
 * The rhythm, in days, half of which a date has to be away from the last take.
 * One number for a pair of plans: the new one's when both are once a week or
 * more rarely, the old one's when that was counted every three to six days. 0
 * leaves no date out: the next day is a dose of its own after a daily one, and
 * every date of a plan more often than once a week is.
 */
export function rhythmThatDecides(
  old: { days: number; isCounted: boolean },
  next: number,
): number {
  if (next < WEEK_DAYS) return 0;
  if (old.days >= WEEK_DAYS) return next;
  return old.isCounted && old.days >= 3 ? old.days : 0;
}

/** The days between two doses of a plan: the fewest from `since` on. */
export function rhythmOf(
  plan: CanonicalSchedule,
  clock: string,
  since: Date,
  ctx: RecurrenceContext,
): number {
  if (plan.rollingIntervalDays) return plan.rollingIntervalDays;
  const dates = occurrencesBetween(
    plan,
    since,
    new Date(+since + REACH_DAYS * DAY_MS),
    ctx,
  ).filter(({ timeOfDay }) => timeOfDay === clock);
  return Math.min(
    ...dates
      .slice(1)
      .map(({ at }, i) => daysApart(at, dates[i]!.at, ctx.timeZone)),
  );
}

/**
 * Whether the first date of a changed plan is the dose of `at`: fewer days of
 * the calendar away than half the rhythm. Exactly half is not, and two minutes
 * never decide: weekly put on every other week falls a week after the last
 * take, and that date is asked for, not the one two weeks later.
 */
export const isSameDose = (input: {
  at: Date;
  to: Date;
  rhythm: number;
  userTz: string;
}): boolean => daysApart(input.to, input.at, input.userTz) < input.rhythm / 2;

/** The first date of the new plan from `now` on, its rhythm and what decides. */
export function firstDateOf(input: {
  plan: CanonicalSchedule;
  clock: string;
  old: { days: number; isCounted: boolean };
  now: Date;
  ctx: RecurrenceContext;
  userTz: string;
}): { to: Date; days: number; rhythm: number } | null {
  const { plan, clock, old, now, ctx, userTz } = input;
  const reach = new Date(+now + REACH_DAYS * DAY_MS);
  const [to, second] = occurrencesBetween(plan, now, reach, ctx)
    .filter(({ timeOfDay }) => timeOfDay === clock)
    .map(({ at }) => at);
  if (!to) return null;
  // The only date within reach: as far from the next one as can be.
  const days = second ? daysApart(second, to, userTz) : REACH_DAYS;
  return { to, days, rhythm: rhythmThatDecides(old, days) };
}
