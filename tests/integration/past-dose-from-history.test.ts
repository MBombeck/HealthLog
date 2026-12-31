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
import { userDayKey } from "@/lib/tz/format";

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

describe("a step and the medication's dose name different amounts", () => {
  const json = (path: string, method: string, body: unknown) =>
    new NextRequest(`http://localhost/api/medications${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  const dayKey = (days: number) => userDayKey(ago(days), "Europe/Berlin");
  const at = (id: string) => ({ params: Promise.resolve({ id }) });

  /** 10 mg for 60 days, added the way every client adds a medication. */
  async function added() {
    const { POST } = await import("@/app/api/medications/route");
    const res = await POST(
      json("", "POST", {
        name: "Mounjaro",
        dose: "10 mg",
        treatmentClass: "GLP1",
        startsOn: dayKey(60),
        schedules: [{ windowStart: "07:00", windowEnd: "08:00" }],
      }),
    );
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { data: { id: string } }).data.id;
    // 60 days back, with the entry of it and an older one of the account.
    const createdAt = ago(60);
    await db.medication.update({ where: { id }, data: { createdAt } });
    await db.auditLog.updateMany({
      where: { action: "medication.create" },
      data: { createdAt },
    });
    await db.auditLog.create({
      data: { userId: USER_ID, action: "auth.login", createdAt: ago(70) },
    });
    await step(id, 10, 60);
    return id;
  }

  /** The iPhone's "add step": it does not touch the medication. */
  async function step(id: string, doseValue: number, days: number) {
    const { POST } = await import("@/app/api/medications/[id]/glp1/route");
    const effectiveFrom = ago(days).toISOString();
    const res = await POST(
      json(`/${id}/glp1`, "POST", {
        doseChange: { effectiveFrom, doseValue, doseUnit: "mg" },
      }),
      at(id),
    );
    expect(res.status).toBeLessThan(300);
  }

  /** What moves the row's last write without a word about the dose. */
  async function dailyUse(id: string) {
    const { POST } = await import("@/app/api/medications/[id]/intake/route");
    for (const days of [8, 1]) {
      const takenAt = ago(days).toISOString();
      const body = { takenAt, scheduledFor: takenAt };
      const res = await POST(json(`/${id}/intake`, "POST", body), at(id));
      expect(res.status).toBeLessThan(300);
    }
    await db.medication.update({
      where: { id },
      data: { lowStockNotifiedAt: new Date() },
    });
  }

  async function edit(id: string, body: unknown) {
    const { PUT } = await import("@/app/api/medications/[id]/route");
    expect((await PUT(json(`/${id}`, "PUT", body), at(id))).status).toBe(200);
  }

  async function seen() {
    const data = await collectDoctorReportData(
      USER_ID,
      { start: ago(20), end: new Date(), days: 20 },
      selectionFromLeaves([
        "MEDICATION_LIST",
        "MEDICATION_ADMINISTRATIONS",
        "GLP1_THERAPY",
      ]),
    );
    const { buildGlp1SnapshotBlock } =
      await import("@/lib/ai/coach/glp1-snapshot");
    const coach = await buildGlp1SnapshotBlock(
      USER_ID,
      new Date(),
      "Europe/Berlin",
    );
    return {
      today: (await day(dayKey(0))).running,
      intake: (await day(dayKey(8))).intakes,
      list: data.medications.map((m) => m.dose),
      listed: data.medicationAdministrations?.map((a) => a.dose?.value ?? null),
      glp1: data.glp1?.medications.map((m) => m.currentDose?.value ?? null),
      coach: coach?.medications.map((m) => m.currentDose?.value ?? null),
    };
  }

  const STEP_STANDS = {
    today: ["12.5 mg"],
    intake: ["12.5 mg"],
    list: ["12.5 mg"],
    listed: [12.5, 12.5],
    glp1: [12.5],
    coach: [12.5],
  };

  it("takes a step recorded after the dose was set, whatever else was written", async () => {
    const id = await added();
    await step(id, 12.5, 10);
    await dailyUse(id);
    await edit(id, { name: "Mounjaro pen" });
    expect(await seen()).toEqual(STEP_STANDS);
  });

  it("leaves the doses open once the dose was edited after the step", async () => {
    const id = await added();
    await step(id, 12.5, 10);
    await edit(id, { dose: "15 mg" });
    await dailyUse(id);
    expect(await seen()).toEqual({
      today: ["15 mg"],
      intake: [null],
      list: ["15 mg"],
      listed: [null, null],
      glp1: [null],
      coach: [null],
    });
  });

  it("takes an old step uploaded late for what it is", async () => {
    const id = await added();
    await db.medicationDoseChange.deleteMany({});
    // The dose was set 60 days ago; this one ended before.
    await step(id, 5, 200);
    const own = {
      today: ["10 mg"],
      intake: [null],
      list: ["10 mg"],
      listed: [null, null],
      glp1: [null],
      coach: [null],
    };
    // Also where the upload is the last write of all.
    await dailyUse(id);
    await db.medicationDoseChange.updateMany({
      data: { createdAt: new Date() },
    });
    expect(await seen()).toEqual(own);
    // An import adds a medication without an entry of its own.
    await db.auditLog.deleteMany({ where: { action: "medication.create" } });
    expect(await seen()).toEqual(own);
  });

  it("files a changed dose with the edit or not at all", async () => {
    const id = await added();
    await db.$executeRawUnsafe(
      `ALTER TABLE "audit_logs" ADD CONSTRAINT "no_edit" CHECK ("action" <> 'medication.update') NOT VALID`,
    );
    try {
      const { PUT } = await import("@/app/api/medications/[id]/route");
      const res = await PUT(json(`/${id}`, "PUT", { dose: "15 mg" }), at(id));
      expect(res.status).toBe(500);
    } finally {
      await db.$executeRawUnsafe(
        `ALTER TABLE "audit_logs" DROP CONSTRAINT "no_edit"`,
      );
    }
    const row = await db.medication.findUniqueOrThrow({ where: { id } });
    expect(row.dose).toBe("10 mg");
  });

  it("needs a log that reaches back to the step", async () => {
    const id = await added();
    await step(id, 12.5, 10);
    await dailyUse(id);
    // The older entries are past their retention, the oldest left is newer
    // than the medication and older than the step.
    await db.auditLog.deleteMany({});
    const oldest = await db.auditLog.create({
      data: { userId: USER_ID, action: "auth.login", createdAt: ago(30) },
    });
    expect(await seen()).toEqual(STEP_STANDS);
    const unknown = {
      today: [null],
      intake: [null],
      list: [null],
      listed: [null, null],
      glp1: [null],
      coach: [null],
    };
    // Newer than the step: the dose may have been set in between.
    await db.auditLog.update({
      where: { id: oldest.id },
      data: { createdAt: ago(5) },
    });
    expect(await seen()).toEqual(unknown);
    // So it is after a restore: what was edited before has another id.
    await db.auditLog.update({
      where: { id: oldest.id },
      data: { createdAt: ago(70) },
    });
    expect(await seen()).toEqual(STEP_STANDS);
    await db.auditLog.create({
      data: {
        userId: USER_ID,
        action: "admin.backups.restore.start",
        details: JSON.stringify({ backupId: "b", ownerId: USER_ID }),
      },
    });
    expect(await seen()).toEqual(unknown);
    await db.auditLog.deleteMany({});
    expect(await seen()).toEqual(unknown);
  });
});
