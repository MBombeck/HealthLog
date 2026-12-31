/**
 * Which days of a window hold anything, by section (v1.42, #613).
 *
 * Feeds the row of day dots under a chart and tells a list which of its dates
 * open a day with content. Dates and section keys only: no value, no title,
 * no free text. Bounded to at most `DAY_INDEX_MAX_SPAN_DAYS` days, and each
 * section reads one column of its own table over the window.
 *
 * Only what happens on a day marks it. Something that runs through days (a
 * medication, an illness, a trip) would mark every one of them and say
 * nothing; its start and end mark theirs. The weather row exists for every
 * day and marks none.
 *
 * The sleep dot is a close reading: a night is filed under the day it woke
 * on, and the index takes a stage row ending after 18:00 as part of the next
 * night. The day itself reconstructs the night exactly.
 */
import { pauseEraSpan } from "@/lib/medications/medication-active";
import {
  MeasurementType,
  type MeasurementType as MeasurementTypeValue,
} from "@/generated/prisma/enums";

import {
  DAY_SECTION_KEYS,
  type DayIndexResponse,
  type DaySectionKey,
} from "@/lib/day/contract";
import { readLocalDaysWithReadings } from "@/lib/day/daily-stats";
import { loadNotableRange } from "@/lib/day/notable";
import { dayReadingVisible, type DayAccess } from "@/lib/day/sections";
import { readCustomMetrics } from "@/lib/custom-metrics/day-values";
import { prisma } from "@/lib/db";
import { SCREENER_INSTRUMENTS } from "@/lib/validations/mental-health";
import { reminderKindNotIn } from "@/lib/measurement-reminders/kind-where";
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";
import { effectiveMoodTz } from "@/lib/mood/date-key";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import {
  dateOnlyKey,
  dateOnlyWindow,
  dayKeyAsUtcMidnight,
  statedOrInstantDayKey,
} from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

type DayMarks = Map<string, Set<DaySectionKey>>;

function mark(
  marks: DayMarks,
  day: string,
  section: DaySectionKey,
  from: string,
  to: string,
): void {
  if (day < from || day > to) return;
  let set = marks.get(day);
  if (!set) marks.set(day, (set = new Set()));
  set.add(section);
}

interface IndexFrame {
  userId: string;
  from: string;
  to: string;
  tz: string;
  start: Date;
  end: Date;
  marks: DayMarks;
  /** {@link DayAccess.hiddenTypes}, for the check-ups that watch one. */
  hiddenTypes: readonly MeasurementTypeValue[];
  /** The scores are not shared, and the stored readiness with them. */
  withoutReadiness: boolean;
}

/** Mark every instant's local day. */
function markInstants(
  frame: IndexFrame,
  section: DaySectionKey,
  instants: ReadonlyArray<Date | null>,
): void {
  for (const at of instants) {
    if (at)
      mark(
        frame.marks,
        userDayKey(at, frame.tz),
        section,
        frame.from,
        frame.to,
      );
  }
}

async function measurementDays(
  frame: IndexFrame,
  types: readonly MeasurementTypeValue[],
  section: DaySectionKey,
  shiftHours: number,
): Promise<void> {
  const days = await readLocalDaysWithReadings({
    userId: frame.userId,
    types,
    from: frame.start,
    to: frame.end,
    tz: frame.tz,
    shiftHours,
    withoutReadiness: frame.withoutReadiness,
  });
  for (const day of days) mark(frame.marks, day, section, frame.from, frame.to);
}

/** The days one of the person's own metrics was logged on. */
async function customMetricDays(frame: IndexFrame): Promise<void> {
  const metrics = await readCustomMetrics({
    userId: frame.userId,
    from: frame.start,
    to: frame.end,
  });
  for (const { entries } of metrics) {
    markInstants(
      frame,
      "values",
      entries.map((entry) => entry.measuredAt),
    );
  }
}

const instantWindow = (frame: IndexFrame) => ({
  gte: frame.start,
  lt: frame.end,
});

const calendarWindow = (frame: IndexFrame) =>
  dateOnlyWindow(frame.from, frame.to);

/** Mark the calendar date of every date-only value. */
function markDates(
  frame: IndexFrame,
  section: DaySectionKey,
  dates: ReadonlyArray<Date | null>,
): void {
  for (const date of dates) {
    if (date)
      mark(frame.marks, dateOnlyKey(date), section, frame.from, frame.to);
  }
}

/** The per-section readers of the index. */
const INDEX_READERS: Partial<
  Record<DaySectionKey, (frame: IndexFrame) => Promise<void>>
> = {
  async medications(frame) {
    const startKey = dayKeyAsUtcMidnight(frame.from);
    const endKey = dayKeyAsUtcMidnight(frame.to);
    const [intakes, changes, meds, courses, pauses] = await Promise.all([
      prisma.medicationIntakeEvent.findMany({
        where: {
          userId: frame.userId,
          deletedAt: null,
          skipped: false,
          takenAt: instantWindow(frame),
          ...TRACKED_INTAKE_EVENT_WHERE,
        },
        select: { takenAt: true },
      }),
      prisma.medicationDoseChange.findMany({
        where: {
          medication: { userId: frame.userId },
          // Half a day more on each side: a step stated by its date stands
          // at noon UTC, which is another local day from UTC+12 on.
          effectiveFrom: {
            gte: new Date(frame.start.getTime() - 14 * 3_600_000),
            lt: new Date(frame.end.getTime() + 14 * 3_600_000),
          },
        },
        select: { effectiveFrom: true },
      }),
      prisma.medication.findMany({
        where: {
          userId: frame.userId,
          OR: [
            { startsOn: { gte: startKey, lte: endKey } },
            { endsOn: { gte: startKey, lte: endKey } },
          ],
        },
        select: { startsOn: true, endsOn: true },
      }),
      prisma.medicationCourse.findMany({
        where: {
          userId: frame.userId,
          OR: [
            { startsOn: { gte: startKey, lte: endKey } },
            { endsOn: { gte: startKey, lte: endKey } },
          ],
        },
        select: { startsOn: true, endsOn: true },
      }),
      prisma.medicationPauseEra.findMany({
        where: {
          userId: frame.userId,
          OR: [
            { pausedAt: instantWindow(frame) },
            { resumedAt: instantWindow(frame) },
          ],
        },
        select: {
          pausedAt: true,
          resumedAt: true,
          medication: { select: { endsOn: true, endedAt: true } },
        },
      }),
    ]);
    markInstants(
      frame,
      "medications",
      intakes.map((r) => r.takenAt),
    );
    for (const { effectiveFrom } of changes) {
      const day = statedOrInstantDayKey(effectiveFrom, frame.tz);
      mark(frame.marks, day, "medications", frame.from, frame.to);
    }
    // A pause stands inside its course, as the day view reads it: one set
    // after the course ended marks nothing, and a resume after the course's
    // last day marks no day.
    markInstants(
      frame,
      "medications",
      pauses.flatMap((r) => {
        const span = pauseEraSpan(r, frame.tz);
        if (span === null) return [];
        const resumedShown =
          r.resumedAt !== null &&
          userDayKey(r.resumedAt, frame.tz) === span.end;
        return resumedShown ? [r.pausedAt, r.resumedAt] : [r.pausedAt];
      }),
    );
    for (const row of [...meds, ...courses]) {
      for (const date of [row.startsOn, row.endsOn]) {
        if (date)
          mark(
            frame.marks,
            dateOnlyKey(date),
            "medications",
            frame.from,
            frame.to,
          );
      }
    }
  },
  async illness(frame) {
    const [episodes, logs] = await Promise.all([
      prisma.illnessEpisode.findMany({
        where: {
          userId: frame.userId,
          deletedAt: null,
          OR: [
            { onsetAt: instantWindow(frame) },
            { resolvedAt: instantWindow(frame) },
          ],
        },
        select: { onsetAt: true, resolvedAt: true },
      }),
      prisma.illnessDayLog.findMany({
        where: {
          userId: frame.userId,
          deletedAt: null,
          date: { gte: frame.from, lte: frame.to },
        },
        select: { date: true },
      }),
    ]);
    markInstants(
      frame,
      "illness",
      episodes.flatMap((r) => [r.onsetAt, r.resolvedAt]),
    );
    for (const log of logs)
      mark(frame.marks, log.date, "illness", frame.from, frame.to);
  },
  async symptoms(frame) {
    const rows = await prisma.symptomEvent.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        occurredAt: instantWindow(frame),
      },
      select: { occurredAt: true },
    });
    markInstants(
      frame,
      "symptoms",
      rows.map((r) => r.occurredAt),
    );
  },
  async allergies(frame) {
    const rows = await prisma.allergy.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        onsetAt: calendarWindow(frame),
      },
      select: { onsetAt: true },
    });
    markDates(
      frame,
      "allergies",
      rows.map((r) => r.onsetAt),
    );
  },
  async labs(frame) {
    const rows = await prisma.labResult.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        takenAt: instantWindow(frame),
      },
      select: { takenAt: true },
    });
    markInstants(
      frame,
      "labs",
      rows.map((r) => r.takenAt),
    );
  },
  async imaging(frame) {
    const rows = await prisma.imagingExam.findMany({
      where: { userId: frame.userId, performedAt: calendarWindow(frame) },
      select: { performedAt: true },
    });
    markDates(
      frame,
      "imaging",
      rows.map((r) => r.performedAt),
    );
  },
  async ecg(frame) {
    const rows = await prisma.ecgRecording.findMany({
      where: { userId: frame.userId, recordedAt: instantWindow(frame) },
      select: { recordedAt: true },
    });
    markInstants(
      frame,
      "ecg",
      rows.map((r) => r.recordedAt),
    );
  },
  async visits(frame) {
    const rows = await prisma.encounter.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        status: { in: ["DONE", "PLANNED"] },
        occurredAt: instantWindow(frame),
      },
      select: { occurredAt: true },
    });
    markInstants(
      frame,
      "visits",
      rows.map((r) => r.occurredAt),
    );
  },
  async vaccinations(frame) {
    const rows = await prisma.vaccinationRecord.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        occurredAt: calendarWindow(frame),
      },
      select: { occurredAt: true },
    });
    markDates(
      frame,
      "vaccinations",
      rows.map((r) => r.occurredAt),
    );
  },
  async checkups(frame) {
    const rows = await prisma.measurementReminderEvent.findMany({
      where: {
        userId: frame.userId,
        kind: "SATISFIED",
        occurredAt: instantWindow(frame),
        reminder: {
          deletedAt: null,
          origin: "VORSORGE",
          ...reminderKindNotIn(frame.hiddenTypes),
        },
      },
      select: { occurredAt: true },
    });
    markInstants(
      frame,
      "checkups",
      rows.map((r) => r.occurredAt),
    );
  },
  async documents(frame) {
    const days = calendarWindow(frame);
    const rows = await prisma.inboundDocument.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        OR: [{ reportDate: days }, { reportDate: null, documentDate: days }],
      },
      select: { reportDate: true, documentDate: true },
    });
    markDates(
      frame,
      "documents",
      rows.map((r) => r.reportDate ?? r.documentDate),
    );
  },
  async mood(frame) {
    const rows = await prisma.moodEntry.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        date: { gte: frame.from, lte: frame.to },
      },
      select: { date: true },
      distinct: ["date"],
    });
    for (const row of rows)
      mark(frame.marks, row.date, "mood", frame.from, frame.to);
  },
  async assessments(frame) {
    const rows = await prisma.mentalHealthAssessment.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        // AUDIT-C (v1.43) is not a screener and marks no day.
        instrument: { in: [...SCREENER_INSTRUMENTS] },
        takenAt: {
          gte: new Date(frame.start.getTime() - 14 * 3_600_000),
          lt: new Date(frame.end.getTime() + 14 * 3_600_000),
        },
      },
      select: { takenAt: true, tz: true },
    });
    for (const row of rows) {
      const tz = row.tz ? effectiveMoodTz(row) : frame.tz;
      mark(
        frame.marks,
        userDayKey(row.takenAt, tz),
        "assessments",
        frame.from,
        frame.to,
      );
    }
  },
  async workouts(frame) {
    const rows = await prisma.workout.findMany({
      where: { userId: frame.userId, startedAt: instantWindow(frame) },
      select: { startedAt: true },
    });
    markInstants(
      frame,
      "workouts",
      rows.map((r) => r.startedAt),
    );
  },
  async cycle(frame) {
    const rows = await prisma.cycleDayLog.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        date: { gte: frame.from, lte: frame.to },
      },
      select: { date: true },
    });
    for (const row of rows)
      mark(frame.marks, row.date, "cycle", frame.from, frame.to);
  },
  async lifeEvents(frame) {
    const rows = await prisma.lifeEvent.findMany({
      where: {
        userId: frame.userId,
        deletedAt: null,
        precision: "DAY",
        startDate: { gte: frame.from, lte: frame.to },
      },
      select: { startDate: true },
    });
    for (const row of rows)
      mark(frame.marks, row.startDate, "lifeEvents", frame.from, frame.to);
  },
};

export async function loadDayIndex(args: {
  recordId: string;
  from: string;
  to: string;
  access: DayAccess;
  tz: string;
}): Promise<DayIndexResponse> {
  const { recordId, from, to, access, tz } = args;
  const frame: IndexFrame = {
    userId: recordId,
    from,
    to,
    tz,
    start: startOfLocalDayKey(from, tz),
    end: startOfLocalDayKey(shiftDateKey(to, 1), tz),
    marks: new Map(),
    hiddenTypes: access.hiddenTypes,
    withoutReadiness: !access.readable.has("scores"),
  };
  const visible = (type: MeasurementTypeValue) =>
    dayReadingVisible(type, access);
  const valueTypes = access.readable.has("values")
    ? Object.values(MeasurementType).filter(
        (t) => t !== "SLEEP_DURATION" && visible(t),
      )
    : [];
  const sleepTypes =
    access.readable.has("sleep") && visible("SLEEP_DURATION")
      ? (["SLEEP_DURATION"] as MeasurementTypeValue[])
      : [];

  const readers = [...access.readable].flatMap((section) => {
    const reader = INDEX_READERS[section];
    return reader ? [reader(frame)] : [];
  });
  const [, , , notable] = await Promise.all([
    measurementDays(frame, valueTypes, "values", 0),
    measurementDays(frame, sleepTypes, "sleep", 6),
    Promise.all([
      ...readers,
      ...(access.readable.has("values") ? [customMetricDays(frame)] : []),
    ]),
    valueTypes.length === 0
      ? Promise.resolve([])
      : loadUserSourcePriority(recordId).then((priorityJson) =>
          loadNotableRange({
            userId: recordId,
            from,
            to,
            tz,
            priorityJson,
            typeVisible: (t) => valueTypes.includes(t),
            gaps: false,
          }),
        ),
  ]);

  const days: DayIndexResponse["days"] = {};
  for (const day of [...frame.marks.keys()].sort()) {
    const held = frame.marks.get(day) ?? new Set<DaySectionKey>();
    days[day] = DAY_SECTION_KEYS.filter((section) => held.has(section));
  }
  return {
    from,
    to,
    days,
    notable: [...new Set(notable.map((n) => n.date))].sort(),
  };
}
