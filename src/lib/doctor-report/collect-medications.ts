/**
 * The doctor report's two medication reads and the list rows made from them,
 * apart from the collector that assembles the report around them.
 */
import { prisma } from "@/lib/db";
import { courseStatusOn, dayKeyOfDate } from "@/lib/medications/course-window";
import { pauseErasInCourse } from "@/lib/medications/medication-active";
import { userDayKey } from "@/lib/tz/format";
import type { ReportMedicationState } from "@/lib/doctor-report-types";
import {
  COURSES_COMPLIANCE_SELECT,
  SCHEDULE_COMPLIANCE_SELECT,
} from "@/lib/analytics/compliance";

/**
 * The medications the report window holds: a course, a scheduled dose or
 * (without courses) their own dates overlap the window, and they were in use
 * in it. Pausing, archiving and taking a one-time dose all turn the `active`
 * switch off, and the switch says how things stand today, not in the window.
 * So one that is off now still belongs when a dose was taken or skipped
 * inside the window, or when its running pause began after the window did.
 * How it stood at the window's end is `medicationStateAt`.
 */
export function findReportMedications(
  userId: string,
  window: { start: Date; end: Date; firstDay: Date; lastDay: Date },
) {
  const { start, end, firstDay, lastDay } = window;
  return prisma.medication.findMany({
    // The report describes its window, and a link can pin that window
    // in the past: a medication whose course had not begun by the
    // window's end, or had ended before it began, is not part of it.
    // One with a dose scheduled inside the window was taken then,
    // whenever it was entered. Dose history and the last intake stop
    // at the window's end too, so a report for March does not show a
    // dose set in June.
    //
    // #1024 — a medication taken in courses is part of the
    // window when one of its courses overlaps it; the row's own
    // window is only the latest course. One without courses keeps
    // the rule above.
    where: {
      userId,
      AND: [
        {
          OR: [
            { active: true },
            {
              pauseEras: {
                some: { resumedAt: null, pausedAt: { gte: start } },
              },
            },
            {
              intakeEvents: {
                some: {
                  deletedAt: null,
                  scheduledFor: { gte: start, lte: end },
                  OR: [{ takenAt: { not: null } }, { skipped: true }],
                },
              },
            },
          ],
        },
      ],
      OR: [
        {
          courses: {
            some: {
              startsOn: { lte: lastDay },
              OR: [{ endsOn: null }, { endsOn: { gte: firstDay } }],
            },
          },
        },
        {
          // A dose logged inside the window outside every course and outside
          // the row's own dates (the person knows better than the window)
          // still places it.
          intakeEvents: {
            some: {
              deletedAt: null,
              scheduledFor: { gte: start, lte: end },
            },
          },
        },
        {
          courses: { none: {} },
          AND: [
            {
              OR: [
                { startsOn: { lte: lastDay } },
                { startsOn: null, createdAt: { lte: end } },
              ],
            },
            { OR: [{ endsOn: null }, { endsOn: { gte: firstDay } }] },
          ],
        },
      ],
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    include: {
      schedules: {
        select: { ...SCHEDULE_COMPLIANCE_SELECT, label: true },
      },
      scheduleRevisions: {
        orderBy: [{ validFrom: "asc" }, { id: "asc" }],
        select: {
          id: true,
          validFrom: true,
          validUntil: true,
          payload: true,
          supersededByRevisionId: true,
        },
      },
      pauseEras: { select: { pausedAt: true, resumedAt: true } },
      // #1024 — the courses, so a gap between two expects nothing.
      courses: COURSES_COMPLIANCE_SELECT,
      doseChanges: {
        where: { effectiveFrom: { lte: end } },
        orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
      },
      // The last take that stands: a deleted dose (undone, or merged as a
      // second row of its slot) is not the last one.
      intakeEvents: {
        where: { deletedAt: null, takenAt: { not: null, lte: end } },
        orderBy: [{ takenAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { takenAt: true, injectionSite: true },
      },
    },
  });
}

/** The window's scheduled doses with the medication fields the report prints. */
export function findReportIntakeEvents(userId: string, start: Date, end: Date) {
  return prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      scheduledFor: { gte: start, lte: end },
    },
    include: {
      medication: {
        select: {
          id: true,
          name: true,
          dose: true,
          atcCode: true,
          rxNormCode: true,
          deliveryForm: true,
          asNeeded: true,
        },
      },
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
}

type ReportMedication = Awaited<
  ReturnType<typeof findReportMedications>
>[number];

/**
 * The pauses the report reads for one medication, each inside its course.
 * Every pause made in the app leaves an era; a switch that is off without an
 * open one (a restored or older record) says nothing about when, so the
 * medication counts as in use up to its last dose and as paused after it.
 * Expecting doses beyond that would print missed ones nobody was due.
 */
export function reportPauseEras(
  m: ReportMedication,
  timeZone: string,
): Array<{ pausedAt: Date; resumedAt: Date | null }> {
  const eras = pauseErasInCourse(m.pauseEras, m, timeZone);
  if (m.active || m.oneShot || m.pauseEras.some((e) => e.resumedAt === null)) {
    return eras;
  }
  const lastTake = m.intakeEvents[0]?.takenAt ?? m.createdAt;
  return [...eras, { pausedAt: lastTake, resumedAt: null }];
}

/**
 * How a medication stood at the window's end: paused by an era that covers
 * it, over because its one dose was taken, or null while it ran. Read from
 * the record's dates and never from today's switch, so a report for March
 * does not call a drug paused that was paused in June.
 */
function medicationStateAt(
  m: ReportMedication,
  end: Date,
  timeZone: string,
): ReportMedicationState | null {
  const lastTake = m.intakeEvents[0]?.takenAt ?? null;
  if (m.oneShot && lastTake) {
    return { kind: "ONE_TIME_TAKEN", on: userDayKey(lastTake, timeZone) };
  }
  const pause = reportPauseEras(m, timeZone).find(
    (e) => e.pausedAt <= end && (e.resumedAt === null || e.resumedAt > end),
  );
  if (!pause) return null;
  const recorded = m.pauseEras.some(
    (e) => e.pausedAt.getTime() === pause.pausedAt.getTime(),
  );
  return {
    kind: "PAUSED",
    since: recorded ? userDayKey(pause.pausedAt, timeZone) : null,
  };
}

/**
 * The medication list rows: each medication with the courses inside the
 * window and how it stood at the window's end.
 */
export function toReportMedicationRows(
  medications: readonly ReportMedication[],
  window: { end: Date; firstDay: Date; lastDay: Date; timeZone: string },
) {
  const { end, firstDay, lastDay, timeZone } = window;
  return medications.map((m) => ({
    id: m.id,
    name: m.name,
    dose: m.dose,
    asNeeded: m.asNeeded,
    state: medicationStateAt(m, end, timeZone),
    atcCode: m.atcCode,
    rxNormCode: m.rxNormCode,
    schedules: m.schedules.map((s) => ({
      windowStart: s.windowStart,
      windowEnd: s.windowEnd,
      label: s.label,
    })),
    // The courses inside the window, one line each (#1024).
    courses: m.courses
      .filter(
        (c) =>
          c.startsOn.getTime() <= lastDay.getTime() &&
          (c.endsOn === null || c.endsOn.getTime() >= firstDay.getTime()),
      )
      .map((c) => ({
        startsOn: dayKeyOfDate(c.startsOn),
        endsOn: c.endsOn ? dayKeyOfDate(c.endsOn) : null,
        status: courseStatusOn(c, dayKeyOfDate(lastDay)),
      })),
  }));
}
