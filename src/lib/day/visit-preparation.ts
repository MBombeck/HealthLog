/**
 * "Since the last visit": the window a person brings to the next appointment
 * (v1.42, #613).
 *
 * The observations of `notable.ts` over the window (extremes, first readings
 * and, here only, gaps) plus the context changes that happened in it: dose
 * changes, medications and courses starting or ending, pauses, illnesses
 * starting or ending, vaccinations, procedures and the days with new lab
 * results. A list, oldest first, no ranking and no reading of causes. The
 * view shows the first few and puts the rest behind "All".
 *
 * Each change belongs to a day section and appears only when the caller may
 * read that section; observations need the readings.
 */
import { LAB_MARKER_NAME_SELECT, labMarkerName } from "@/lib/labs/marker-name";
import { pauseEraSpan } from "@/lib/medications/medication-active";
import type {
  DayChange,
  DayNotableWindowResponse,
  DaySectionKey,
} from "@/lib/day/contract";
import { DAY_NOTABLE_MAX_SPAN_DAYS } from "@/lib/day/contract";
import { loadNotableRange } from "@/lib/day/notable";
import { openText } from "@/lib/day/open-text";
import { dayReadingVisible, type DayAccess } from "@/lib/day/sections";
import { prisma } from "@/lib/db";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import {
  dateOnlyKey,
  dateOnlyWindow,
  dayKeyAsUtcMidnight,
} from "@/lib/tz/date-only";
import { daysBetweenDateKeys, shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { visitPath } from "@/lib/encounters/visit-links";
import { labDayHref, recordHref } from "@/lib/links/hrefs";
import { loadVisitPreparations } from "@/lib/encounters/preparation-read";
import {
  NOT_MERGED_AWAY,
  OF_VISIBLE_MEDICATION,
} from "@/lib/medications/merge/not-merged";

/** The window when the record holds no visit the caller may see. */
export const FALLBACK_WINDOW_DAYS = 90;

/** At most this many lab analytes are named on one lab day. */
const LAB_NAMES_PER_DAY = 5;

interface Window {
  userId: string;
  from: string;
  to: string;
  tz: string;
  start: Date;
  end: Date;
}

function change(
  date: string,
  section: DaySectionKey,
  rest: Omit<DayChange, "date" | "section" | "count"> & { count?: number },
): DayChange {
  return { date, section, count: 1, ...rest };
}

async function medicationChanges(w: Window): Promise<DayChange[]> {
  const startKey = dayKeyAsUtcMidnight(w.from);
  const endKey = dayKeyAsUtcMidnight(w.to);
  const inWindow = { gte: w.start, lt: w.end };
  const [doseChanges, meds, courses, pauses] = await Promise.all([
    prisma.medicationDoseChange.findMany({
      where: {
        medication: { userId: w.userId, ...NOT_MERGED_AWAY },
        effectiveFrom: inWindow,
      },
      select: {
        id: true,
        medicationId: true,
        effectiveFrom: true,
        medication: { select: { name: true } },
      },
    }),
    prisma.medication.findMany({
      where: {
        userId: w.userId,
        OR: [
          { startsOn: { gte: startKey, lte: endKey } },
          { endsOn: { gte: startKey, lte: endKey } },
        ],
        ...NOT_MERGED_AWAY,
      },
      select: { id: true, name: true, startsOn: true, endsOn: true },
    }),
    prisma.medicationCourse.findMany({
      where: {
        userId: w.userId,
        ...OF_VISIBLE_MEDICATION,
        OR: [
          { startsOn: { gte: startKey, lte: endKey } },
          { endsOn: { gte: startKey, lte: endKey } },
        ],
      },
      select: {
        id: true,
        medicationId: true,
        startsOn: true,
        endsOn: true,
        medication: { select: { name: true } },
      },
    }),
    prisma.medicationPauseEra.findMany({
      where: {
        userId: w.userId,
        ...OF_VISIBLE_MEDICATION,
        OR: [{ pausedAt: inWindow }, { resumedAt: inWindow }],
      },
      select: {
        id: true,
        medicationId: true,
        pausedAt: true,
        resumedAt: true,
        medication: { select: { name: true, endsOn: true, endedAt: true } },
      },
    }),
  ]);
  const out: DayChange[] = [];
  const within = (day: string) => day >= w.from && day <= w.to;
  for (const row of doseChanges) {
    out.push(
      change(userDayKey(row.effectiveFrom, w.tz), "medications", {
        kind: "doseChange",
        id: row.id,
        title: row.medication.name,
        href: recordHref("medicationHistory", row.medicationId),
      }),
    );
  }
  for (const med of meds) {
    const href = recordHref("medication", med.id);
    const start = med.startsOn ? dateOnlyKey(med.startsOn) : null;
    const end = med.endsOn ? dateOnlyKey(med.endsOn) : null;
    if (start && within(start)) {
      out.push(
        change(start, "medications", {
          kind: "medicationStart",
          id: med.id,
          title: med.name,
          href,
        }),
      );
    }
    if (end && within(end)) {
      out.push(
        change(end, "medications", {
          kind: "medicationEnd",
          id: med.id,
          title: med.name,
          href,
        }),
      );
    }
  }
  for (const course of courses) {
    const href = recordHref("medication", course.medicationId);
    const start = dateOnlyKey(course.startsOn);
    const end = course.endsOn ? dateOnlyKey(course.endsOn) : null;
    if (within(start)) {
      out.push(
        change(start, "medications", {
          kind: "courseStart",
          id: course.id,
          title: course.medication.name,
          href,
        }),
      );
    }
    if (end && within(end)) {
      out.push(
        change(end, "medications", {
          kind: "courseEnd",
          id: course.id,
          title: course.medication.name,
          href,
        }),
      );
    }
  }
  for (const pause of pauses) {
    // A pause stands inside its course, as on the day view: one set after
    // the course ended is none, and a resume after it is not shown.
    const span = pauseEraSpan(pause, w.tz);
    if (span === null) continue;
    const href = recordHref("medication", pause.medicationId);
    const start = span.start;
    if (within(start)) {
      out.push(
        change(start, "medications", {
          kind: "pauseStart",
          id: pause.id,
          title: pause.medication.name,
          href,
        }),
      );
    }
    if (pause.resumedAt) {
      const end = userDayKey(pause.resumedAt, w.tz);
      if (end === span.end && within(end)) {
        out.push(
          change(end, "medications", {
            kind: "pauseEnd",
            id: pause.id,
            title: pause.medication.name,
            href,
          }),
        );
      }
    }
  }
  return out;
}

async function illnessChanges(w: Window): Promise<DayChange[]> {
  const inWindow = { gte: w.start, lt: w.end };
  const rows = await prisma.illnessEpisode.findMany({
    where: {
      userId: w.userId,
      deletedAt: null,
      OR: [{ onsetAt: inWindow }, { resolvedAt: inWindow }],
    },
    select: { id: true, label: true, onsetAt: true, resolvedAt: true },
  });
  const out: DayChange[] = [];
  for (const row of rows) {
    const href = recordHref("illness", row.id);
    if (row.onsetAt >= w.start && row.onsetAt < w.end) {
      out.push(
        change(userDayKey(row.onsetAt, w.tz), "illness", {
          kind: "illnessOnset",
          id: row.id,
          title: row.label,
          href,
        }),
      );
    }
    if (row.resolvedAt && row.resolvedAt >= w.start && row.resolvedAt < w.end) {
      out.push(
        change(userDayKey(row.resolvedAt, w.tz), "illness", {
          kind: "illnessResolved",
          id: row.id,
          title: row.label,
          href,
        }),
      );
    }
  }
  return out;
}

async function vaccinationChanges(w: Window): Promise<DayChange[]> {
  const rows = await prisma.vaccinationRecord.findMany({
    where: {
      userId: w.userId,
      deletedAt: null,
      occurredAt: dateOnlyWindow(w.from, w.to), // a date, not an instant
    },
    select: {
      id: true,
      occurredAt: true,
      vaccineName: true,
      antigenSlug: true,
      customVaccine: { select: { name: true } },
    },
  });
  return rows.map((row) =>
    change(dateOnlyKey(row.occurredAt), "vaccinations", {
      kind: "vaccination",
      id: row.id,
      title:
        row.vaccineName ?? row.customVaccine?.name ?? row.antigenSlug ?? "",
      href: recordHref("vaccination", row.id),
    }),
  );
}

async function procedureChanges(w: Window): Promise<DayChange[]> {
  const rows = await prisma.encounter.findMany({
    where: {
      userId: w.userId,
      deletedAt: null,
      status: "DONE",
      kind: "PROCEDURE",
      occurredAt: { gte: w.start, lt: w.end },
    },
    select: { id: true, occurredAt: true, reasonEncrypted: true },
  });
  return rows.map((row) =>
    change(userDayKey(row.occurredAt, w.tz), "visits", {
      kind: "procedure",
      id: row.id,
      title: openText(row.reasonEncrypted, "procedure reason") ?? "",
      href: visitPath(row.id),
    }),
  );
}

async function labChanges(w: Window): Promise<DayChange[]> {
  const rows = await prisma.labResult.findMany({
    where: {
      userId: w.userId,
      deletedAt: null,
      takenAt: { gte: w.start, lt: w.end },
    },
    select: {
      id: true,
      analyte: true,
      biomarker: LAB_MARKER_NAME_SELECT,
      takenAt: true,
      biomarkerId: true,
    },
    orderBy: [{ takenAt: "asc" }, { analyte: "asc" }],
  });
  const byDay = new Map<
    string,
    { ids: string[]; names: string[]; markers: (string | null)[] }
  >();
  for (const row of rows) {
    const day = userDayKey(row.takenAt, w.tz);
    const slot = byDay.get(day) ?? { ids: [], names: [], markers: [] };
    slot.ids.push(row.id);
    slot.markers.push(row.biomarkerId);
    const name = labMarkerName(row);
    if (!slot.names.includes(name)) slot.names.push(name);
    byDay.set(day, slot);
  }
  return [...byDay].map(([day, slot]) =>
    change(day, "labs", {
      kind: "labResult",
      id: slot.ids[0],
      title: slot.names.slice(0, LAB_NAMES_PER_DAY).join(", "),
      count: slot.ids.length,
      href: labDayHref(day, slot.markers),
    }),
  );
}

const CHANGE_READERS: ReadonlyArray<
  [DaySectionKey, (w: Window) => Promise<DayChange[]>]
> = [
  ["medications", medicationChanges],
  ["illness", illnessChanges],
  ["vaccinations", vaccinationChanges],
  ["visits", procedureChanges],
  ["labs", labChanges],
];

/** The local date of the last completed visit before `today`, if any. */
async function lastVisitDay(
  userId: string,
  tz: string,
  before: Date,
): Promise<string | null> {
  const row = await prisma.encounter.findFirst({
    where: {
      userId,
      deletedAt: null,
      status: "DONE",
      occurredAt: { lt: before },
    },
    select: { occurredAt: true },
    orderBy: { occurredAt: "desc" },
  });
  return row ? userDayKey(row.occurredAt, tz) : null;
}

/**
 * The first day of the window the next planned visit prepares, exactly as
 * `EncounterDTO.preparation.from` publishes it on that visit: the same visit
 * (the soonest PLANNED one still ahead) and the same rule
 * (`loadVisitPreparations`). Null when nothing is booked.
 */
async function nextVisitPreparationFrom(
  recordId: string,
  now: Date,
): Promise<string | null> {
  const next = await prisma.encounter.findFirst({
    where: {
      userId: recordId,
      deletedAt: null,
      status: "PLANNED",
      occurredAt: { gt: now },
    },
    select: {
      id: true,
      occurredAt: true,
      kind: true,
      status: true,
      practitionerId: true,
      practitioner: { select: { name: true, specialty: true } },
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });
  if (!next) return null;
  const preparations = await loadVisitPreparations(
    prisma,
    recordId,
    [next],
    now,
  );
  return preparations.get(next.id)?.from ?? null;
}

export async function loadSinceLastVisit(args: {
  recordId: string;
  access: DayAccess;
  tz: string;
  today: string;
  from?: string;
  to?: string;
  now?: Date;
}): Promise<DayNotableWindowResponse> {
  const { recordId, access, tz } = args;
  const to = args.to ?? args.today;
  let from: string;
  let anchor: DayNotableWindowResponse["anchor"];
  if (args.from) {
    from = args.from;
    anchor = "requested";
  } else {
    // Without `from`, the window the web shows: the one the next planned
    // visit prepares. The web passes that day as `from`; a client that asks
    // without one (the shipped iOS app) got the window since the last
    // completed visit of any kind instead, a different list for the same
    // appointment. Without a booked visit, the last completed one.
    const visitsReadable = access.readable.has("visits");
    const prepared = visitsReadable
      ? await nextVisitPreparationFrom(recordId, args.now ?? new Date())
      : null;
    if (prepared !== null && prepared <= to) {
      from = prepared;
      anchor = "nextVisit";
    } else {
      const last = visitsReadable
        ? await lastVisitDay(recordId, tz, startOfLocalDayKey(to, tz))
        : null;
      from = last ?? shiftDateKey(to, -FALLBACK_WINDOW_DAYS);
      anchor = last ? "lastVisit" : "fallback";
    }
  }
  if (daysBetweenDateKeys(from, to) >= DAY_NOTABLE_MAX_SPAN_DAYS) {
    from = shiftDateKey(to, -(DAY_NOTABLE_MAX_SPAN_DAYS - 1));
  }

  const w: Window = {
    userId: recordId,
    from,
    to,
    tz,
    start: startOfLocalDayKey(from, tz),
    end: startOfLocalDayKey(shiftDateKey(to, 1), tz),
  };
  const valuesReadable = access.readable.has("values");
  const [observations, ...changeLists] = await Promise.all([
    valuesReadable
      ? loadUserSourcePriority(recordId).then((priorityJson) =>
          loadNotableRange({
            userId: recordId,
            from,
            to,
            tz,
            priorityJson,
            typeVisible: (type) => dayReadingVisible(type, access),
            gaps: true,
          }),
        )
      : Promise.resolve([]),
    ...CHANGE_READERS.filter(([section]) => access.readable.has(section)).map(
      ([, read]) => read(w),
    ),
  ]);

  return {
    from,
    to,
    anchor,
    observations: observations.map(({ date, kind, type, params }) => ({
      date,
      kind,
      type,
      params,
    })),
    changes: changeLists
      .flat()
      .sort(
        (a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind),
      ),
  };
}
