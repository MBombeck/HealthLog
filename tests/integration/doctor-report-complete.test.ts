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
import {
  ALL_LEAF_IDS,
  type ReportLeafId,
} from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

import { userDayKey } from "@/lib/tz/format";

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

async function makeUser(): Promise<string> {
  const user = await getPrismaClient().user.create({
    data: {
      username: "complete-report",
      email: "complete-report@example.test",
      timezone: "Europe/Berlin",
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

describe("visits", () => {
  it("leaves out what did not happen and names what is only planned", async () => {
    const userId = await makeUser();
    for (const [status, reason, daysAgo] of [
      ["DONE", "Attended visit", 5],
      ["PLANNED", "Booked visit", 4],
      ["CANCELLED", "Called-off visit", 3],
      ["NO_SHOW", "Missed visit", 2],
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
