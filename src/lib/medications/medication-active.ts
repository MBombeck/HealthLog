/**
 * #1952 — whether a medication counts as active: the one rule.
 *
 * The stored `active` column is the person's switch (pausing or archiving
 * writes false). On its own it does not say whether the medication is still
 * being taken: a course whose end date has passed is over whatever the
 * switch says, and a backfilled course entered with both dates in the past
 * never had its switch turned off. So a medication is active when its switch
 * is on AND its course has not ended (`courseStatusAt`: ENDED after `endsOn`
 * on the person's clock, or from the `endedAt` instant of "End course"). An
 * upcoming course is active; it is planned, not over.
 *
 * Nothing is stored and no row is migrated: every reader resolves it here, so
 * a row written before this rule reads correctly at once.
 *
 * Two forms. Server code holds the dates and asks {@link isMedicationActiveAt}.
 * A client holds the read wire, where the server already publishes the
 * resolved `courseStatus`, and asks {@link isMedicationActive} with it; it
 * never re-derives the calendar rule from the dates.
 */
import {
  courseStatusAt,
  type CourseStatus,
} from "@/lib/medications/course-window";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

/** The rule over the switch and the server-resolved course position. */
export function isMedicationActive(medication: {
  active: boolean;
  courseStatus?: CourseStatus | null;
}): boolean {
  return medication.active && medication.courseStatus !== "ENDED";
}

/** The rule for a medication row read with its window, at `now`. */
export function isMedicationActiveAt(
  medication: {
    active: boolean;
    startsOn: Date | null;
    endsOn: Date | null;
    endedAt?: Date | null;
  },
  now: Date,
  timeZone: string,
): boolean {
  return isMedicationActive({
    active: medication.active,
    courseStatus: courseStatusAt(medication, now, timeZone),
  });
}

/**
 * #1952 — a pause era's span in day keys on the person's clock, read inside
 * its medication's course. A pause stands inside the course: once the course
 * is over (`courseStatusAt` ENDED), one still open, or resumed after the
 * course's last day, stops on that day, and one set after the course ended is
 * no pause of anything (null). While the course runs the span is as stored.
 * Applied at read time, so an open pause written before this rule reads
 * correctly without touching the row.
 */
export function pauseEraSpan(
  era: {
    pausedAt: Date;
    resumedAt: Date | null;
    medication: { endsOn: Date | null; endedAt?: Date | null };
  },
  timeZone: string,
  now: Date = new Date(),
): { start: string; end: string | null } | null {
  const start = userDayKey(era.pausedAt, timeZone);
  const resumed = era.resumedAt ? userDayKey(era.resumedAt, timeZone) : null;
  const { endsOn, endedAt } = era.medication;
  const over =
    endsOn &&
    courseStatusAt({ startsOn: null, endsOn, endedAt }, now, timeZone) ===
      "ENDED"
      ? dateOnlyKey(endsOn)
      : null;
  if (over === null) return { start, end: resumed };
  if (start > over) return null;
  return { start, end: resumed === null || resumed > over ? over : resumed };
}
