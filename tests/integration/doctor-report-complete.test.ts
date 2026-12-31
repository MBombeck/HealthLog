/**
 * The doctor report is complete and true: what was taken in the period is in
 * it however the medication stands today, a dose still to come is not missed,
 * a visit that did not happen is not listed, and the emergency sheet follows
 * the emergency card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { renderDoctorReportPdfBytes } from "@/lib/doctor-report-pdf-core";
import { readPdfText } from "@/lib/documents/pdfjs";
import { loadEmergencyCard } from "@/lib/emergency-card/card-data";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { endCurrentCourse } from "@/lib/medications/courses";
import {
  ALL_LEAF_IDS,
  type ReportLeafId,
} from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { getPrismaClient, truncateAllTables } from "./setup";

const DAY_MS = 86_400_000;
/** A Tuesday noon in Berlin, away from both clock changes. */
const NOW = new Date("2026-06-16T10:00:00.000Z");
const RANGE = {
  start: new Date("2026-06-09T22:00:00.000Z"),
  end: NOW,
  days: 7,
};

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

async function makeUser(timezone = "Europe/Berlin"): Promise<string> {
  const user = await getPrismaClient().user.create({
    data: {
      username: "complete-report",
      email: "complete-report@example.test",
      timezone,
    },
  });
  return user.id;
}

/** 08:00 in Berlin on the day `daysAgo` days before NOW. */
const slot = (daysAgo: number) =>
  new Date(Date.parse("2026-06-16T06:00:00.000Z") - daysAgo * DAY_MS);

/** That day as the report names it. */
const dayKey = (daysAgo: number) => userDayKey(slot(daysAgo), "Europe/Berlin");

async function daily(
  userId: string,
  name: string,
  data: Record<string, unknown> = {},
): Promise<string> {
  const med = await getPrismaClient().medication.create({
    data: {
      userId,
      name,
      dose: "5 mg",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      schedules: {
        create: {
          windowStart: "08:00",
          windowEnd: "09:00",
          timesOfDay: ["08:00"],
          scheduleType: "SCHEDULED",
        },
      },
      ...data,
    },
  });
  return med.id;
}

async function take(userId: string, medicationId: string, days: number[]) {
  await getPrismaClient().medicationIntakeEvent.createMany({
    data: days.map((d) => ({
      userId,
      medicationId,
      scheduledFor: slot(d),
      takenAt: slot(d),
    })),
  });
}

async function course(
  userId: string,
  medicationId: string,
  startsOn: string,
  endsOn: string,
) {
  await getPrismaClient().medicationCourse.create({
    data: {
      userId,
      medicationId,
      startsOn: new Date(`${startsOn}T00:00:00.000Z`),
      endsOn: new Date(`${endsOn}T00:00:00.000Z`),
    },
  });
}

const collect = (
  userId: string,
  range = RANGE,
  leaves: readonly ReportLeafId[] = ALL_LEAF_IDS,
) => collectDoctorReportData(userId, range, selectionFromLeaves(leaves));

async function pdfText(data: Awaited<ReturnType<typeof collect>>) {
  return readPdfText(
    renderDoctorReportPdfBytes(data, {
      t: getServerTranslator("en").t,
      locale: "en",
      userTz: "Europe/Berlin",
      timeFormat: "AUTO",
      dateFormat: "AUTO",
    }),
  );
}

describe("adherence", () => {
  it("never counts a dose still to come as missed", async () => {
    const userId = await makeUser();
    const id = await daily(userId, "Ramipril");
    await take(userId, id, [0, 1, 2, 3, 4, 5, 6]);

    // A caller that hands the collector a window up to the next appointment.
    const ahead = await collect(userId, {
      ...RANGE,
      end: new Date(NOW.getTime() + 14 * DAY_MS),
      days: 21,
    });
    expect(ahead.compliance[id]).toMatchObject({
      taken: 7,
      missed: 0,
      total: 7,
    });
  });

  it("still counts an evening dose nobody took once its day is long over", async () => {
    const userId = await makeUser();
    const id = await daily(userId, "Evening drug", {
      schedules: {
        create: {
          windowStart: "22:00",
          windowEnd: "23:30",
          timesOfDay: ["22:00"],
          scheduleType: "SCHEDULED",
        },
      },
    });
    const past = await collect(userId, {
      start: new Date("2026-05-31T22:00:00.000Z"),
      end: new Date("2026-06-02T21:59:59.999Z"),
      days: 2,
    });
    expect(past.compliance[id]).toMatchObject({ taken: 0, missed: 2 });
  });
});

describe("medications of the period", () => {
  it("lists what was taken in it, however it stands today", async () => {
    const prisma = getPrismaClient();
    const userId = await makeUser();

    const running = await daily(userId, "Running");
    const paused = await daily(userId, "Paused", {
      active: false,
      pausedAt: slot(3),
    });
    await prisma.medicationPauseEra.create({
      data: { userId, medicationId: paused, pausedAt: slot(3) },
    });
    // Switched off before pauses were recorded: no era says when.
    const switchedOff = await daily(userId, "Switched off", { active: false });
    const single = await daily(userId, "Single dose", {
      active: false,
      oneShot: true,
      startsOn: new Date("2026-06-14T00:00:00.000Z"),
      endsOn: new Date("2026-06-14T00:00:00.000Z"),
    });
    const longGone = await daily(userId, "Long gone", { active: false });
    await prisma.medicationPauseEra.create({
      data: {
        userId,
        medicationId: longGone,
        pausedAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    });
    // A one-time dose is stored with its course of one day.
    await course(userId, single, "2026-06-14", "2026-06-14");
    await take(userId, running, [0, 1, 2, 3, 4, 5, 6]);
    await take(userId, paused, [4, 5, 6]);
    await take(userId, switchedOff, [5, 6]);
    await take(userId, single, [2]);
    await take(userId, longGone, [150]);

    const data = await collect(userId);
    expect(data.medications.map((m) => [m.name, m.state])).toEqual([
      ["Paused", { kind: "PAUSED", since: dayKey(3) }],
      ["Running", null],
      ["Single dose", { kind: "ONE_TIME_TAKEN", on: dayKey(2) }],
      ["Switched off", { kind: "PAUSED", since: null }],
    ]);
    // Nothing was due once it was off.
    expect(data.compliance[paused].missed).toBe(0);
    expect(data.compliance[switchedOff].missed).toBe(0);

    // Every logged dose belongs to a listed medication, in every format.
    const listed = new Set(data.medications.map((m) => m.name));
    for (const dose of data.medicationAdministrations ?? []) {
      expect(listed.has(dose.medicationName), dose.medicationName).toBe(true);
    }
    const statements = buildFhirDocumentBundle(data, { insuranceNumber: null })
      .entry.map((e) => e.resource)
      .flatMap((r) =>
        r.resourceType === "MedicationStatement"
          ? [[r.medicationCodeableConcept.text, r.status]]
          : [],
      );
    expect(Object.fromEntries(statements)).toEqual({
      Paused: "on-hold",
      Running: "active",
      "Single dose": "completed",
      "Switched off": "on-hold",
    });

    const text = await pdfText(data);
    expect(text).toContain("Medication list");
    expect(text).toContain("Paused since");
    expect(text).toContain("Logged doses");
    // The one-time dose names its day once, not as a course of one day too.
    expect(text).toContain("One-time dose");
    expect(text).not.toContain("Course");
    expect(text).not.toContain("Long gone");
  });

  it("reads the state at the end of the period, not today's", async () => {
    const prisma = getPrismaClient();
    const userId = await makeUser();
    const id = await daily(userId, "Paused in June", {
      active: false,
      pausedAt: slot(3),
    });
    await prisma.medicationPauseEra.create({
      data: { userId, medicationId: id, pausedAt: slot(3) },
    });
    const march = await collect(userId, {
      start: new Date("2026-02-28T23:00:00.000Z"),
      end: new Date("2026-03-28T22:59:59.999Z"),
      days: 28,
    });
    expect(march.medications.map((m) => [m.name, m.state])).toEqual([
      ["Paused in June", null],
    ]);
  });

  it("keeps what a finished course missed when it was switched off later", async () => {
    // Switching off a course that is over records no pause: it was not being
    // taken any more. Reading one into it turned 3 of 5 into 100 %.
    const userId = await makeUser();
    const dates = {
      startsOn: new Date("2026-06-10T00:00:00.000Z"),
      endsOn: new Date("2026-06-14T00:00:00.000Z"),
    };
    const id = await daily(userId, "Antibiotic", { active: false, ...dates });
    await course(userId, id, "2026-06-10", "2026-06-14");
    await take(userId, id, [6, 5, 4]);

    const data = await collect(userId);
    expect(data.medications.map((m) => [m.name, m.state])).toEqual([
      ["Antibiotic", null],
    ]);
    expect(data.compliance[id]).toMatchObject({ taken: 3, missed: 2 });
    const statuses = buildFhirDocumentBundle(data, { insuranceNumber: null })
      .entry.map((e) => e.resource)
      .flatMap((r) =>
        r.resourceType === "MedicationStatement" ? [r.status] : [],
      );
    expect(statuses).toEqual(["completed"]);
  });

  it("lists a finished course without a logged dose, switched off later", async () => {
    // Left on, the same course is listed with everything missed. Switching it
    // off after its end says nothing about the period, tracked or not.
    const userId = await makeUser();
    const span = async (
      name: string,
      start: string,
      end: string,
      more = {},
    ) => {
      const id = await daily(userId, name, {
        startsOn: new Date(`${start}T00:00:00.000Z`),
        endsOn: new Date(`${end}T00:00:00.000Z`),
        ...more,
      });
      await course(userId, id, start, end);
      return id;
    };
    const off = { active: false };
    const inside = ["2026-06-11", "2026-06-13"] as const;
    const on = await span("Left on", ...inside);
    const tracked = await span("Tracked", ...inside, off);
    const untracked = await span("Untracked", ...inside, {
      ...off,
      trackIntake: false,
    });
    await span("Before the period", "2026-05-01", "2026-05-07", off);
    // Paused before the period began and never resumed: not taken in it.
    const paused = await span("Paused before", "2026-05-20", "2026-06-13", off);
    await getPrismaClient().medicationPauseEra.create({
      data: {
        userId,
        medicationId: paused,
        pausedAt: new Date("2026-05-25T08:00:00.000Z"),
      },
    });

    const data = await collect(userId);
    expect(data.medications.map((m) => [m.name, m.state])).toEqual([
      ["Left on", null],
      ["Tracked", null],
      ["Untracked", null],
    ]);
    expect(data.compliance[on]).toMatchObject({ taken: 0, missed: 3 });
    expect(data.compliance[tracked]).toMatchObject({ taken: 0, missed: 3 });
    expect(data.compliance[untracked]).toBeUndefined();
    const statuses = buildFhirDocumentBundle(data, { insuranceNumber: null })
      .entry.map((e) => e.resource)
      .flatMap((r) =>
        r.resourceType === "MedicationStatement" ? [r.status] : [],
      );
    expect(statuses).toEqual(Array(3).fill("completed"));

    // A period that ends while the course ran holds it as running.
    const during = await collect(userId, {
      ...RANGE,
      end: new Date("2026-06-12T21:59:59.999Z"),
      days: 3,
    });
    expect(during.medications.map((m) => m.name)).toContain("Tracked");
    expect(during.compliance[tracked]).toMatchObject({ taken: 0, missed: 2 });
  });

  it("reads a course ended today as over", async () => {
    const prisma = getPrismaClient();
    const userId = await makeUser();
    const startsOn = new Date("2026-06-10T00:00:00.000Z");
    const id = await daily(userId, "Ended today", {
      treatmentClass: "GLP1",
      startsOn,
    });
    await prisma.medicationCourse.create({
      data: { userId, medicationId: id, startsOn },
    });
    // "End course", two hours before the report.
    vi.setSystemTime(new Date("2026-06-16T08:00:00.000Z"));
    await endCurrentCourse({
      userId,
      medicationId: id,
      timeZone: "Europe/Berlin",
    });
    vi.setSystemTime(NOW);
    await prisma.medicationDoseChange.create({
      data: {
        medicationId: id,
        effectiveFrom: new Date("2026-06-10T12:00:00.000Z"),
        doseValue: 1,
        doseUnit: "mg",
      },
    });
    const data = await collect(userId);
    expect(data.medications[0].courses?.[0]?.status).toBe("ENDED");
    expect(data.glp1?.medications[0].currentDose).toBeNull();
    expect(data.emergency?.medications ?? []).toEqual([]);
  });

  it("does not take the last dose of the period for the last one ever", async () => {
    const userId = await makeUser();
    const id = await daily(userId, "Stopped in April", { active: false });
    // Daily from 1 March to 28 April, no pause on record.
    await take(
      userId,
      id,
      Array.from({ length: 59 }, (_, i) => 49 + i),
    );
    const march = await collect(userId, {
      start: new Date("2026-02-28T23:00:00.000Z"),
      end: new Date("2026-03-31T21:59:59.999Z"),
      days: 31,
    });
    expect(march.medications.map((m) => [m.name, m.state])).toEqual([
      ["Stopped in April", null],
    ]);
    const spring = await collect(userId, {
      start: new Date("2026-02-28T23:00:00.000Z"),
      end: NOW,
      days: 108,
    });
    expect(spring.medications[0].state).toEqual({
      kind: "PAUSED",
      since: null,
    });
    expect(spring.compliance[id].missed).toBe(0);
  });

  it("reads a pause older than the pause history from its own date", async () => {
    const userId = await makeUser();
    const id = await daily(userId, "Old pause", {
      active: false,
      pausedAt: slot(3),
    });
    await take(userId, id, [90, 5, 6]);
    const state = (data: Awaited<ReturnType<typeof collect>>) =>
      data.medications.map((m) => [m.name, m.state]);

    expect(state(await collect(userId))).toEqual([
      ["Old pause", { kind: "PAUSED", since: dayKey(3) }],
    ]);
    // It ran in March, whatever its last dose of that month was.
    const march = await collect(userId, {
      start: new Date("2026-02-28T23:00:00.000Z"),
      end: new Date("2026-03-28T22:59:59.999Z"),
      days: 28,
    });
    expect(state(march)).toEqual([["Old pause", null]]);
  });

  it("counts a last dose taken before its slot when no pause is dated", async () => {
    const userId = await makeUser();
    const id = await daily(userId, "Restored", { active: false });
    await take(userId, id, [5]);
    await getPrismaClient().medicationIntakeEvent.create({
      data: {
        userId,
        medicationId: id,
        scheduledFor: slot(4),
        takenAt: new Date(slot(4).getTime() - 10 * 60_000),
      },
    });
    const data = await collect(userId);
    expect(data.compliance[id]).toMatchObject({ taken: 2 });
  });

  it("gives no current dose for an injection that was paused or has ended", async () => {
    const prisma = getPrismaClient();
    const userId = await makeUser();
    const glp1 = { treatmentClass: "GLP1" as const, dose: "2.5 mg" };
    const current = await daily(userId, "Tirzepatide", glp1);
    const paused = await daily(userId, "Semaglutide", {
      ...glp1,
      active: false,
      pausedAt: slot(3),
    });
    await prisma.medicationPauseEra.create({
      data: { userId, medicationId: paused, pausedAt: slot(3) },
    });
    const ended = await daily(userId, "Liraglutide", {
      ...glp1,
      startsOn: new Date("2026-05-01T00:00:00.000Z"),
      endsOn: new Date("2026-06-12T00:00:00.000Z"),
    });
    await course(userId, ended, "2026-05-01", "2026-06-12");
    for (const medicationId of [current, paused, ended]) {
      await take(userId, medicationId, [5, 6]);
      await prisma.medicationDoseChange.create({
        data: {
          medicationId,
          effectiveFrom: new Date("2026-05-01T00:00:00.000Z"),
          doseValue: 2.5,
          doseUnit: "mg",
        },
      });
    }

    // The block alone: no medication list beside it says who was paused.
    const data = await collect(userId, RANGE, ["GLP1_THERAPY"]);
    expect(
      data.glp1?.medications.map((m) => [m.name, m.currentDose?.value ?? null]),
    ).toEqual([
      ["Liraglutide", null],
      ["Semaglutide", null],
      ["Tirzepatide", 2.5],
    ]);
    const text = await pdfText(data);
    expect(text.match(/Current dose/g)).toHaveLength(1);
    expect(text).toContain("Paused since");
    expect(text).toMatch(/Course\s+\S/);
  });

  it("prints a list on its own, without the adherence table", async () => {
    const userId = await makeUser();
    await daily(userId, "Ibuprofen", { asNeeded: true });
    const text = await pdfText(
      await collect(userId, RANGE, ["MEDICATION_LIST"]),
    );
    expect(text).toContain("Ibuprofen");
    expect(text).toContain("As needed");
  });
});

describe("a report whose last day is today", () => {
  it("holds what is recorded for today, though stamped later than now", async () => {
    const prisma = getPrismaClient();
    // 09:20 in Berlin: before noon UTC, where a value with a date only
    // stands, and before the slot of a dose already taken.
    const morning = new Date("2026-06-16T07:20:00.000Z");
    vi.setSystemTime(morning);
    const userId = await makeUser();
    await prisma.labResult.create({
      data: {
        userId,
        analyte: "Ferritin",
        value: 42,
        unit: "ng/mL",
        takenAt: new Date("2026-06-16T12:00:00.000Z"),
      },
    });
    const id = await daily(userId, "Ramipril", {
      createdAt: new Date("2026-06-15T22:00:00.000Z"),
      schedules: {
        create: {
          windowStart: "10:00",
          windowEnd: "11:00",
          timesOfDay: ["10:00"],
          scheduleType: "SCHEDULED",
        },
      },
    });
    await prisma.medicationIntakeEvent.create({
      data: {
        userId,
        medicationId: id,
        scheduledFor: new Date("2026-06-16T08:00:00.000Z"),
        takenAt: new Date("2026-06-16T07:15:00.000Z"),
      },
    });
    await daily(userId, "Still due today", {
      createdAt: new Date("2026-06-15T22:00:00.000Z"),
      schedules: {
        create: {
          windowStart: "20:00",
          windowEnd: "21:00",
          timesOfDay: ["20:00"],
          scheduleType: "SCHEDULED",
        },
      },
    });

    const data = await collect(userId, { ...RANGE, end: morning });
    expect(data.labResults?.map((l) => l.analyte)).toEqual(["Ferritin"]);
    expect(data.medicationAdministrations).toHaveLength(1);
    expect(data.compliance[id]).toMatchObject({ taken: 1, missed: 0 });
    expect(Object.values(data.compliance).some((c) => c.missed > 0)).toBe(
      false,
    );
    // The period stays the one that was asked for.
    expect(data.period.end).toBe(morning.toISOString());
  });
});

describe("values stated by their date only", () => {
  // Such a value stands at noon UTC, which is the next day from UTC+12 on and
  // the same day everywhere else.
  it.each([
    "Pacific/Auckland",
    "Pacific/Tongatapu",
    "Europe/Berlin",
    "America/Los_Angeles",
  ])("belong to the period by that date in %s", async (timezone) => {
    const prisma = getPrismaClient();
    const userId = await makeUser(timezone);
    const at = (day: string) => new Date(`2026-06-${day}T12:00:00.000Z`);
    for (const day of ["09", "10", "15", "16"]) {
      await prisma.labResult.create({
        data: {
          userId,
          analyte: `Day ${day}`,
          value: 42,
          unit: "ng/mL",
          takenAt: at(day),
        },
      });
    }
    const id = await daily(userId, "Tirzepatide", {
      dose: "2.5 mg",
      treatmentClass: "GLP1",
    });
    await prisma.medicationDoseChange.create({
      data: {
        medicationId: id,
        effectiveFrom: at("16"),
        doseValue: 2.5,
        doseUnit: "mg",
      },
    });

    const labsOf = async (from: string, to: string, end?: Date) => {
      const data = await collect(userId, {
        start: startOfLocalDayKey(from, timezone),
        end:
          end ??
          new Date(
            startOfLocalDayKey(shiftDateKey(to, 1), timezone).getTime() - 1,
          ),
        days: 7,
      });
      return {
        labs: (data.labResults ?? []).map((l) => l.analyte),
        dose: data.glp1?.medications[0]?.currentDose?.value ?? null,
      };
    };
    // Up to today, which has not ended yet.
    vi.setSystemTime(startOfLocalDayKey("2026-06-16", timezone));
    vi.setSystemTime(Date.now() + 8 * 3_600_000);
    expect(await labsOf("2026-06-10", "2026-06-16", new Date())).toEqual({
      labs: ["Day 10", "Day 15", "Day 16"],
      dose: 2.5,
    });
    // A period of one's own, long over.
    vi.setSystemTime(NOW.getTime() + 30 * DAY_MS);
    expect(await labsOf("2026-06-10", "2026-06-15")).toEqual({
      labs: ["Day 10", "Day 15"],
      dose: null,
    });
    expect((await labsOf("2026-06-10", "2026-06-16")).dose).toBe(2.5);
  });
});

describe("visits", () => {
  it("leaves out what did not happen and names what is only planned", async () => {
    const userId = await makeUser();
    for (const [status, reason, daysAgo] of [
      ["DONE", "Attended visit", 5],
      ["PLANNED", "Booked visit", 4],
      ["CANCELLED", "Called-off visit", 3],
      ["NO_SHOW", "Missed visit", 2],
      // Today at 14:00, two hours from now.
      ["PLANNED", "The coming visit", -0.25],
    ] as const) {
      await getPrismaClient().encounter.create({
        data: {
          userId,
          kind: "SPECIALIST",
          status,
          occurredAt: slot(daysAgo),
          reasonEncrypted: encryptToBytes(reason),
        },
      });
    }
    const data = await collect(userId);
    expect(data.visits?.map((v) => [v.reason, v.status])).toEqual([
      ["Attended visit", "DONE"],
      ["Booked visit", "PLANNED"],
    ]);
    const text = (await pdfText(data)).replace(/\s+/g, " ");
    expect(text.match(/\(Planned\)/g)).toHaveLength(1);
  });
});

describe("the emergency sheet", () => {
  it("holds the current facts the emergency card holds", async () => {
    const prisma = getPrismaClient();
    const userId = await makeUser();
    await prisma.userHealthProfile.create({
      data: { userId, emergencyBloodType: "O_NEG" },
    });
    await prisma.allergy.createMany({
      data: [
        { userId, substance: "Latex", severity: null },
        { userId, substance: "Penicillin", severity: "SEVERE" },
        {
          userId,
          substance: "Outgrown milk",
          severity: "SEVERE",
          status: "RESOLVED",
        },
      ],
    });
    await prisma.illnessEpisode.createMany({
      data: [
        {
          userId,
          label: "Asthma",
          type: "OTHER",
          lifecycle: "CHRONIC_ONGOING",
          onsetAt: new Date("2015-01-01T00:00:00.000Z"),
        },
        {
          userId,
          label: "Settled gastritis",
          type: "OTHER",
          lifecycle: "CHRONIC_ONGOING",
          onsetAt: new Date("2026-01-01T00:00:00.000Z"),
          resolvedAt: slot(1),
        },
      ],
    });
    await daily(userId, "Current drug");
    const ended = await daily(userId, "Ended drug", {
      startsOn: new Date("2026-06-01T00:00:00.000Z"),
      endsOn: new Date("2026-06-12T00:00:00.000Z"),
    });
    await take(userId, ended, [5, 6]);

    const data = await collect(userId);
    const card = await loadEmergencyCard(userId, "2026-06-16");
    expect(data.emergency?.allergies).toEqual(card.allergies);
    expect(data.emergency?.allergies?.map((a) => a.substance)).toEqual([
      "Penicillin",
      "Latex",
    ]);
    expect(data.emergency?.conditions).toEqual(["Asthma"]);
    expect(data.emergency?.medications?.map((m) => m.name)).toEqual([
      "Current drug",
    ]);
    // The list of the period still names the drug that ended in it.
    expect(data.medications.map((m) => m.name)).toContain("Ended drug");
  });
});
