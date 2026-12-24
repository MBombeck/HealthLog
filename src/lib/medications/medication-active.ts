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
import type { Prisma } from "@/generated/prisma/client";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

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
 * {@link isMedicationActiveAt} as a Prisma filter, for a read that selects
 * the active medications in the query rather than after it: the switch on,
 * not ended by "End course" (`endedAt` still ahead of `now`), and `endsOn`
 * not before `today`, the person's calendar day at `now`
 * (`userDayKey(now, timeZone)`). The same three conditions `courseStatusAt`
 * reads as ENDED, so the query and the row rule agree on every row.
 *
 * Returned as one `AND` member so a caller can sit it beside its own `AND`
 * or `OR` without one overwriting the other.
 */
export function medicationActiveWhere(
  now: Date,
  today: string,
): Prisma.MedicationWhereInput {
  return {
    AND: [
      { active: true },
      { OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
      {
        OR: [{ endsOn: null }, { endsOn: { gte: dayKeyAsUtcMidnight(today) } }],
      },
    ],
  };
}

/**
 * A medication whose latest course is over as a Prisma filter: the ENDED arm
 * of `courseStatusAt`, whatever the switch says. `now` and `today` as in
 * {@link medicationActiveWhere}.
 */
export function medicationCourseOverWhere(
  now: Date,
  today: string,
): Prisma.MedicationWhereInput {
  return {
    OR: [
      { endedAt: { lte: now } },
      { endsOn: { lt: dayKeyAsUtcMidnight(today) } },
    ],
  };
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

/**
 * {@link pauseEraSpan} for a reader that works in instants (the compliance
 * ledger): the era itself while the course runs, the era resumed at the
 * start of the day after the course's last one when it outlasts the course,
 * and null for one set after the course ended.
 */
export function pauseEraInCourse<
  E extends { pausedAt: Date; resumedAt: Date | null },
>(
  era: E,
  medication: { endsOn: Date | null; endedAt?: Date | null },
  timeZone: string,
  now: Date = new Date(),
): E | null {
  const span = pauseEraSpan({ ...era, medication }, timeZone, now);
  if (span === null) return null;
  const resumed = era.resumedAt ? userDayKey(era.resumedAt, timeZone) : null;
  if (span.end === resumed) return era;
  return {
    ...era,
    resumedAt: startOfLocalDayKey(
      shiftDateKey(span.end as string, 1),
      timeZone,
    ),
  };
}

/** {@link pauseEraInCourse} over a medication's eras, the dropped ones left out. */
export function pauseErasInCourse<
  E extends { pausedAt: Date; resumedAt: Date | null },
>(
  eras: readonly E[],
  medication: { endsOn: Date | null; endedAt?: Date | null },
  timeZone: string,
  now: Date = new Date(),
): E[] {
  return eras.flatMap((era) => {
    const kept = pauseEraInCourse(era, medication, timeZone, now);
    return kept ? [kept] : [];
  });
}
