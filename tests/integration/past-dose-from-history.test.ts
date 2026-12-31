/**
 * #2366: after a dose change an earlier day keeps the dose it had. The day
 * view and the doctor report read the dose history through the shipped
 * handlers, against a real Postgres.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-past-dose-from-history-integration-1234567890abcd";
process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const USER_ID = "user-past-dose";
const db = getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(db);
  cookieJar.clear();
  headerJar.clear();
  await db.user.create({
    data: {
      id: USER_ID,
      username: USER_ID,
      email: `${USER_ID}@example.test`,
      timezone: "Europe/Berlin",
    },
  });
  const session = await db.session.create({
    data: { userId: USER_ID, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** An injection on `10 mg` today that started on 5 January. */
async function injection(
  steps: ReadonlyArray<readonly [at: string, dose: number]>,
  schedules: { dose?: string }[] = [{}],
) {
  const med = await db.medication.create({
    data: {
      userId: USER_ID,
      name: "Mounjaro",
      dose: "10 mg",
      treatmentClass: "GLP1",
      startsOn: dayKeyAsUtcMidnight("2026-01-05"),
      doseChanges: {
        create: steps.map(([at, doseValue]) => ({
          effectiveFrom: new Date(at),
          doseValue,
          doseUnit: "mg",
        })),
      },
      schedules: {
        create: schedules.map((s, i) => ({
          windowStart: `0${7 + i}:00`,
          windowEnd: `0${8 + i}:00`,
          ...s,
        })),
      },
    },
  });
  return med.id;
}

async function take(medicationId: string, at: string, doseTaken?: string) {
  await db.medicationIntakeEvent.create({
    data: {
      userId: USER_ID,
      medicationId,
      scheduledFor: new Date(at),
      takenAt: new Date(at),
      doseTaken,
    },
  });
}

async function day(date: string) {
  const { GET } = await import("@/app/api/day/[date]/route");
  const res = await GET(new NextRequest(`http://localhost/api/day/${date}`), {
    params: Promise.resolve({ date }),
  });
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as {
    data: {
      running: { sub: string | null }[];
      events: { kind: string; meta: string | null }[];
    };
  };
  const metaOf = (kind: string) =>
    data.events.filter((e) => e.kind === kind).map((e) => e.meta);
  return {
    running: data.running.map((r) => r.sub),
    intakes: metaOf("intake"),
    start: metaOf("medicationStart"),
  };
}

const STEPS = [
  ["2026-01-05T17:00:00.000Z", 2.5],
  ["2026-02-02T08:00:00.000Z", 5],
  ["2026-03-02T08:00:00.000Z", 10],
] as const;

describe("a past day after a dose change", () => {
  it("shows the dose of that day on the intake, the start and the running entry", async () => {
    const med = await injection(STEPS);
    await take(med, "2026-01-05T06:00:00.000Z");
    await take(med, "2026-02-09T07:00:00.000Z");
    await take(med, "2026-02-16T07:00:00.000Z", "3.75 mg");
    await take(med, "2026-03-09T07:00:00.000Z");

    // The step was entered in the evening of the day it counts from.
    expect(await day("2026-01-05")).toEqual({
      running: ["2.5 mg"],
      intakes: ["2.5 mg"],
      start: ["2.5 mg"],
    });
    expect((await day("2026-02-09")).intakes).toEqual(["5 mg"]);
    expect((await day("2026-02-16")).intakes).toEqual(["3.75 mg"]);
    expect((await day("2026-03-09")).intakes).toEqual(["10 mg"]);
  });

  it("shows no dose for a day before the history began", async () => {
    const med = await injection([["2026-03-02T08:00:00.000Z", 10]]);
    await take(med, "2026-01-05T06:00:00.000Z");
    expect(await day("2026-01-05")).toEqual({
      running: [null],
      intakes: [null],
      start: [null],
    });
  });

  it("names the medication as before without any history, and no single dose", async () => {
    const med = await injection([]);
    await take(med, "2026-01-05T06:00:00.000Z");
    expect(await day("2026-01-05")).toEqual({
      running: ["10 mg"],
      intakes: [null],
      start: [null],
    });
  });

  it("shows no dose from the last step on when the medication's moved without one", async () => {
    const med = await injection(STEPS.slice(0, 2));
    await take(med, "2026-01-12T07:00:00.000Z");
    await take(med, "2026-06-08T07:00:00.000Z");
    expect((await day("2026-01-12")).intakes).toEqual(["2.5 mg"]);
    expect(await day("2026-06-08")).toMatchObject({
      running: [null],
      intakes: [null],
    });
  });

  it("does not put one dose on takes of plans with different amounts", async () => {
    const med = await injection(STEPS, [{ dose: "1 pen" }, { dose: "2 pens" }]);
    await take(med, "2026-02-09T07:00:00.000Z");
    expect((await day("2026-02-09")).intakes).toEqual([null]);
  });
});

describe("the doctor report of an earlier period", () => {
  const february = {
    start: new Date("2026-02-01T00:00:00.000Z"),
    end: new Date("2026-02-20T22:59:59.000Z"),
    days: 20,
  };
  const read = () =>
    collectDoctorReportData(
      USER_ID,
      february,
      selectionFromLeaves([
        "MEDICATION_LIST",
        "MEDICATION_ADMINISTRATIONS",
        "GLP1_THERAPY",
      ]),
    );

  it("lists the dose at the period's end, and each dose with its own", async () => {
    const med = await injection(STEPS);
    await take(med, "2026-02-02T06:00:00.000Z");
    const data = await read();
    expect(data.medications.map((m) => m.dose)).toEqual(["5 mg"]);
    // Taken in the morning of the day the step was entered.
    expect(data.medicationAdministrations?.map((a) => a.dose)).toEqual([
      { value: 5, unit: "mg" },
    ]);
  });

  it("lists the step of the last day and its doses alike, or neither", async () => {
    // 10 mg on the medication, 5 mg the last step: raised in the editor.
    const med = await injection(STEPS.slice(0, 2));
    await take(med, "2026-02-09T07:00:00.000Z");
    const outdated = await read();
    expect(outdated.medications.map((m) => m.dose)).toEqual([null]);
    expect(outdated.medicationAdministrations?.map((a) => a.dose)).toEqual([
      null,
    ]);
    expect(outdated.glp1?.medications.map((m) => m.currentDose)).toEqual([
      null,
    ]);

    await db.medication.update({ where: { id: med }, data: { dose: "5 mg" } });
    const agreed = await read();
    const five = { value: 5, unit: "mg" };
    expect(agreed.medications.map((m) => m.dose)).toEqual(["5 mg"]);
    expect(agreed.medicationAdministrations?.map((a) => a.dose)).toEqual([
      five,
    ]);
    expect(agreed.glp1?.medications.map((m) => m.currentDose)).toMatchObject([
      five,
    ]);
  });

  it("lists none when every step on record is later", async () => {
    await injection([["2026-03-02T08:00:00.000Z", 10]]);
    expect((await read()).medications.map((m) => m.dose)).toEqual([null]);
  });

  it("keeps the medication's own dose while nothing changed since", async () => {
    await injection([["2026-01-05T08:00:00.000Z", 10]]);
    expect((await read()).medications.map((m) => m.dose)).toEqual(["10 mg"]);
  });
});

it("marks a dose step on its stated date in the seizure report", async () => {
  // Noon UTC stands for 2 February; Auckland's clock already reads the 3rd.
  await injection([["2026-02-02T12:00:00.000Z", 10]]);
  await db.seizureEvent.create({
    data: {
      userId: USER_ID,
      onsetAt: new Date("2026-02-01T20:00:00.000Z"),
    },
  });
  const { loadSeizureReport } = await import("@/lib/seizures/report");
  const changesOf = async (start: string, end: string) =>
    (
      await loadSeizureReport(
        USER_ID,
        new Date(start),
        new Date(end),
        "Pacific/Auckland",
      )
    )?.markers
      .filter((m) => m.kind === "change")
      .map((m) => m.date);
  // From 1 February to the end of the 2nd, Auckland time.
  expect(
    await changesOf("2026-01-31T11:00:00.000Z", "2026-02-02T10:59:59.000Z"),
  ).toEqual(["2026-02-02"]);
});
