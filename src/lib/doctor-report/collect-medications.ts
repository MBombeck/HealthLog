/**
 * The doctor report's two medication reads and the list rows made from them,
 * apart from the collector that assembles the report around them.
 */
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { prisma } from "@/lib/db";
import { buildLedgerCompliance } from "@/lib/doctor-report-helpers";
import {
  courseStatusAt,
  courseStatusOn,
  dayKeyOfDate,
  medicationWindow,
} from "@/lib/medications/course-window";
import {
  isMedicationActiveAt,
  medicationCourseOverWhere,
  pauseErasInCourse,
} from "@/lib/medications/medication-active";
import {
  dosesOfWindowWhere,
  readRollingAnchors,
} from "@/lib/medications/adherence";
import { lastDayEnd } from "@/lib/doctor-report-range";
import { readDoseSetAt } from "@/lib/medications/dose-set-at";
import { reportDoseHistory } from "./medications";
import { dateOnlyAtNoonUtc, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import type {
  DoctorReportComplianceIntake,
  ReportMedicationState,
} from "@/lib/doctor-report-types";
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
 * inside the window, when its running pause began after the window did
 * (`pausedAt` for a pause older than the era table), or when it was switched
 * off with its course already over: that is no pause (#1952), so it was in
 * use for as long as its courses ran, whatever was logged.
 * How it stood at the window's end is `medicationStateAt`.
 */
export async function findReportMedications(
  userId: string,
  window: ReportMedicationWindow & { start: Date },
) {
  const { start, end, firstDay, lastDay, timeZone } = window;
  const now = new Date();
  const medications = await prisma.medication.findMany({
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
            { pausedAt: { gte: start } },
            {
              pausedAt: null,
              pauseEras: { none: { resumedAt: null } },
              ...medicationCourseOverWhere(now, userDayKey(now, timeZone)),
            },
            {
              intakeEvents: {
                some: {
                  deletedAt: null,
                  AND: [
                    dosesOfWindowWhere(start, end),
                    { OR: [{ takenAt: { not: null } }, { skipped: true }] },
                  ],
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
              ...dosesOfWindowWhere(start, end),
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
        select: {
          ...SCHEDULE_COMPLIANCE_SELECT,
          label: true,
          dose: true,
          unitsPerDose: true,
        },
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
        // A change stated by its date stands at noon UTC of it, which is past
        // the last day's end from UTC+12 on.
        where: {
          OR: [
            { effectiveFrom: { lte: end } },
            { effectiveFrom: dateOnlyAtNoonUtc(dayKeyOfDate(lastDay)) },
          ],
        },
        orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }],
      },
      // Whether the dose changed since the window: then the row's is another.
      _count: {
        select: {
          doseChanges: { where: { effectiveFrom: { gt: end, lte: now } } },
        },
      },
      // The last take that stands: a deleted dose (undone, or merged as a
      // second row of its slot) is not the last one.
      intakeEvents: {
        where: { deletedAt: null, takenAt: { not: null, lte: end } },
        orderBy: [{ takenAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { takenAt: true, scheduledFor: true, injectionSite: true },
      },
    },
  });
  // Where no pause is dated the last dose stands in for it, and that is the
  // last one on record, not the last one before the window's end.
  const undated = medications.filter((m) => stoppedWithoutDate(m, timeZone));
  const lastDoses =
    undated.length === 0
      ? []
      : await prisma.medicationIntakeEvent.groupBy({
          by: ["medicationId"],
          where: {
            userId,
            medicationId: { in: undated.map((m) => m.id) },
            deletedAt: null,
            takenAt: { not: null },
          },
          _max: { takenAt: true, scheduledFor: true },
        });
  const lastDoseOf = new Map(
    lastDoses.map(({ medicationId, _max }) => [
      medicationId,
      // The slot too, so a last dose taken early stays in.
      new Date(
        Math.max(
          _max.takenAt?.getTime() ?? 0,
          _max.scheduledFor?.getTime() ?? 0,
        ),
      ),
    ]),
  );
  const doseSetAt = await readDoseSetAt(userId, medications, timeZone);
  return medications.map((m) => ({
    ...m,
    ...doseSetAt.get(m.id)!,
    lastDoseAt: lastDoseOf.get(m.id) ?? null,
  }));
}

/**
 * Switched off while its course ran, with no date for it: neither an open
 * pause era nor a `pausedAt`.
 */
function stoppedWithoutDate(
  m: {
    active: boolean;
    oneShot: boolean;
    pausedAt: Date | null;
    pauseEras: Array<{ resumedAt: Date | null }>;
    startsOn: Date | null;
    endsOn: Date | null;
    endedAt: Date | null;
  },
  timeZone: string,
): boolean {
  return (
    !m.active &&
    !m.oneShot &&
    m.pausedAt === null &&
    m.pauseEras.every((e) => e.resumedAt !== null) &&
    isMedicationActiveAt({ ...m, active: true }, new Date(), timeZone)
  );
}

/** The window's doses with the medication fields the report prints. */
export function findReportIntakeEvents(userId: string, start: Date, end: Date) {
  return prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      ...dosesOfWindowWhere(start, end),
    },
    include: {
      medication: {
        select: {
          id: true,
          name: true,
          atcCode: true,
          rxNormCode: true,
          deliveryForm: true,
          appliedToSkin: true,
          asNeeded: true,
        },
      },
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
}

/**
 * The doses the adherence is counted from: the window's own, and before them
 * the last take a rolling plan counts from.
 */
export async function reportLedgerDoses(
  userId: string,
  medications: readonly ReportMedication[],
  intakeEvents: Awaited<ReturnType<typeof findReportIntakeEvents>>,
  start: Date,
): Promise<DoctorReportComplianceIntake[]> {
  const anchors = await readRollingAnchors(userId, medications, start);
  return [...anchors, ...intakeEvents];
}

type ReportMedication = Awaited<
  ReturnType<typeof findReportMedications>
>[number];

/** The window's end, and its first and last day as calendar dates. */
interface ReportMedicationWindow {
  end: Date;
  firstDay: Date;
  lastDay: Date;
  timeZone: string;
}

/**
 * The report's window in the report's zone. A medication's `startsOn` and
 * `endsOn` are calendar dates (stored as UTC midnight), so they compare
 * against the window's first and last day in that zone, not its instants:
 * west of UTC the window starts hours after UTC midnight, and a course that
 * ended on the first day read as over before it began.
 */
export function reportWindowOf(
  range: { start: Date; end: Date },
  timeZone: string,
): ReportMedicationWindow & { start: Date } {
  const end = lastDayEnd(range.end, new Date(), timeZone);
  return {
    start: range.start,
    end,
    firstDay: dayKeyAsUtcMidnight(userDayKey(range.start, timeZone)),
    lastDay: dayKeyAsUtcMidnight(userDayKey(end, timeZone)),
    timeZone,
  };
}

/**
 * The pauses the report reads for one medication, each inside its course.
 * A pause made in the app leaves an open era, one from before the era table
 * only `pausedAt`. A switch that is off with neither has two readings. Turned
 * off after the course was over, it is no pause (#1952), and what the course
 * missed stays missed. Otherwise the record (a restored one) does not say
 * when, so the medication counts as in use up to its last dose and as paused
 * after it: expecting doses beyond that would print missed ones nobody was
 * due.
 */
export function reportPauseEras(
  m: ReportMedication,
  timeZone: string,
): Array<{ pausedAt: Date; resumedAt: Date | null }> {
  const eras: Array<{ pausedAt: Date; resumedAt: Date | null }> = [
    ...m.pauseEras,
  ];
  if (stoppedWithoutDate(m, timeZone)) {
    // The instant after the last dose, so the dose itself stays in.
    const pausedAt = m.lastDoseAt
      ? new Date(m.lastDoseAt.getTime() + 1)
      : m.createdAt;
    eras.push({ pausedAt, resumedAt: null });
  } else if (
    !m.active &&
    !m.oneShot &&
    m.pausedAt &&
    eras.every((e) => e.resumedAt !== null)
  ) {
    eras.push({ pausedAt: m.pausedAt, resumedAt: null });
  }
  return pauseErasInCourse(eras, m, timeZone);
}

/**
 * Medication compliance through the detail page's own ledger. As-needed
 * medications and ones with intake tracking off expect no dose
 * (`expectsDoses`): no rate for them, but they stay on the list. `doses` comes
 * from `reportLedgerDoses`. A dose is missed once the clock has passed its
 * window, never because the report ends.
 */
export function reportCompliance(
  medications: readonly ReportMedication[],
  doses: DoctorReportComplianceIntake[],
  timeZone: string,
  start: Date,
  end: Date,
) {
  return buildLedgerCompliance(
    medications.map((m) => ({
      id: m.id,
      name: m.name,
      asNeeded: m.asNeeded,
      trackIntake: m.trackIntake,
      ...medicationWindow(m),
      oneShot: m.oneShot,
      createdAt: m.createdAt,
      schedules: m.schedules,
      scheduleRevisions: m.scheduleRevisions,
      // The eras are complete: they hold a pause only the switch knows of.
      active: true,
      pausedAt: null,
      pauseEras: reportPauseEras(m, timeZone),
      courses: m.courses,
    })),
    doses,
    timeZone,
    start,
    end,
    new Date(),
  );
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
  const recorded =
    m.pausedAt !== null ||
    m.pauseEras.some((e) => e.pausedAt.getTime() === pause.pausedAt.getTime());
  return {
    kind: "PAUSED",
    since: recorded ? userDayKey(pause.pausedAt, timeZone) : null,
  };
}

/**
 * Whether a medication was being taken at the window's end: not paused, not a
 * one-time dose already taken, and inside a course.
 */
function runsAt(
  m: ReportMedication,
  state: ReportMedicationState | null,
  window: ReportMedicationWindow,
): boolean {
  if (state) return false;
  if (m.courses.length === 0) {
    return courseStatusAt(m, window.end, window.timeZone) === "CURRENT";
  }
  const lastDay = dayKeyOfDate(window.lastDay);
  return m.courses.some((c) => courseStatusOn(c, lastDay) === "CURRENT");
}

/**
 * The medications that were no longer taken at the window's end, with what
 * the report says about each instead of a current dose. By medication id.
 */
export function stoppedMedications(
  medications: readonly ReportMedication[],
  window: ReportMedicationWindow,
) {
  return new Map(
    medications.flatMap((m) => {
      const state = medicationStateAt(m, window.end, window.timeZone);
      if (runsAt(m, state, window)) return [];
      return [[m.id, { state, courses: coursesInWindow(m, window) }] as const];
    }),
  );
}

/** The courses inside the window, one line each (#1024). */
function coursesInWindow(
  m: ReportMedication,
  { firstDay, lastDay }: ReportMedicationWindow,
) {
  return m.courses
    .filter(
      (c) =>
        c.startsOn.getTime() <= lastDay.getTime() &&
        (c.endsOn === null || c.endsOn.getTime() >= firstDay.getTime()),
    )
    .map((c) => ({
      startsOn: dayKeyOfDate(c.startsOn),
      endsOn: c.endsOn ? dayKeyOfDate(c.endsOn) : null,
      status: courseStatusOn(c, dayKeyOfDate(lastDay)),
    }));
}

/**
 * The medication list rows: each medication with the courses inside the
 * window and how it stood at the window's end.
 */
export function toReportMedicationRows(
  medications: readonly ReportMedication[],
  window: ReportMedicationWindow,
) {
  return medications.map((m) => ({
    id: m.id,
    name: m.name,
    dose: reportDoseHistory(m, window.timeZone).textOn(
      dayKeyOfDate(window.lastDay),
    ),
    asNeeded: m.asNeeded,
    state: medicationStateAt(m, window.end, window.timeZone),
    atcCode: m.atcCode,
    rxNormCode: m.rxNormCode,
    deliveryForm: shownDeliveryForm(m),
    schedules: m.schedules.map((s) => ({
      windowStart: s.windowStart,
      windowEnd: s.windowEnd,
      label: s.label,
    })),
    courses: coursesInWindow(m, window),
  }));
}
