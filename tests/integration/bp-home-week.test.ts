/**
 * The guided home blood pressure week on the real path, against Postgres:
 * started over the route, readings entered over the measurement route, read
 * back, reminded, ended, exported and restored, and carried into the doctor
 * report and its FHIR bundle.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { runBpHomeWeekReminderTick } from "@/lib/bp-home-week/reminder";
import type { BpHomeWeekView } from "@/lib/bp-home-week/rule";
import { encrypt } from "@/lib/crypto";
import { readBpWeekOffer } from "@/lib/daily/bp-week-ask";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { observationsFromReportData } from "@/lib/fhir/resources/observation";
import { summariseForVisit } from "@/lib/mcp/doctor-visit-summary";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";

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

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const OWNER = "bpweek-owner";
const OTHER = "bpweek-other";
const PATH = "http://localhost/api/measurements/blood-pressure/home-week";
const START = {
  startDay: "today",
  morningHour: 7,
  eveningHour: 20,
  reminders: true,
};

const today = () => userDayKey(new Date(), TZ);
/** `HH:mm` on day `index` (1 to 7) of a week that ended yesterday. */
const START_KEY = () => shiftDateKey(today(), -7);
function at(index: number, clock: string): Date {
  const [year, month, day] = shiftDateKey(START_KEY(), index - 1)
    .split("-")
    .map(Number);
  const [hour, minute, second = 0] = clock.split(":").map(Number);
  return zonedWallClockToUtc({ year, month, day, hour, minute, second }, TZ);
}

async function signIn(userId: string) {
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.clear();
  cookieJar.set("healthlog_session", session.id);
}

const post = (url: string, body: unknown, key?: string) =>
  new NextRequest(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body: JSON.stringify(body),
  });

async function getWeek(): Promise<BpHomeWeekView | null> {
  const { GET } =
    await import("@/app/api/measurements/blood-pressure/home-week/route");
  const res = await GET();
  expect(res.status).toBe(200);
  return (await res.json()).data.week;
}

async function startWeek(body: unknown = START, key?: string) {
  const { POST } =
    await import("@/app/api/measurements/blood-pressure/home-week/route");
  const res = await POST(post(PATH, body, key));
  return { status: res.status, headers: res.headers, body: await res.json() };
}

async function cancelWeek(id: string) {
  const { POST } =
    await import("@/app/api/measurements/blood-pressure/home-week/[id]/cancel/route");
  const res = await POST(post(`${PATH}/${id}/cancel`, {}), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: await res.json() };
}

/** A reading as the web form sends it. */
async function enter(when: Date, sys: number, dia: number, pulse?: number) {
  const { POST } = await import("@/app/api/measurements/route");
  const measuredAt = when.toISOString();
  const res = await POST(
    post("http://localhost/api/measurements", [
      { type: "BLOOD_PRESSURE_SYS", value: sys, measuredAt },
      { type: "BLOOD_PRESSURE_DIA", value: dia, measuredAt },
      ...(pulse ? [{ type: "PULSE", value: pulse, measuredAt }] : []),
    ]),
  );
  expect(res.status).toBe(201);
}

/** Start over the route, then move the week so that it ended yesterday. */
async function startedAWeekAgo(): Promise<string> {
  const started = await startWeek();
  expect(started.status).toBe(201);
  const { id } = started.body.data.week;
  await prisma.bpHomeWeek.update({
    where: { id },
    data: { startDay: dayKeyAsUtcMidnight(START_KEY()) },
  });
  return id;
}

const MORNINGS = [
  [128, 82],
  [126, 80],
  [130, 84],
  [127, 82],
  [129, 83],
  [126, 81],
];
const EVENINGS = [
  [124, 78],
  [122, 78],
  [125, 79],
  [123, 77],
  [121, 76],
  [123, 78],
];
/** Day 1 (which does not count) and three full days. */
async function enterThreeDays() {
  await enter(at(1, "07:00"), 170, 110);
  await enter(at(1, "07:02"), 168, 108);
  for (let d = 0; d < 3; d += 1) {
    for (let i = 0; i < 2; i += 1) {
      const [ms, md] = MORNINGS[d * 2 + i];
      const [es, ed] = EVENINGS[d * 2 + i];
      await enter(at(2 + d, `07:0${i * 2}`), ms, md, 64);
      await enter(at(2 + d, `20:0${i * 2}`), es, ed, 64);
    }
  }
}

const MEANS = {
  overall: { count: 12, systolic: 125, diastolic: 80 },
  morning: { count: 6, systolic: 128, diastolic: 82 },
  evening: { count: 6, systolic: 123, diastolic: 78 },
  pulse: 64,
  minReadings: 12,
  minPartReadings: 6,
  reference: {
    systolic: 135,
    diastolic: 85,
    citationId: "esh-2021-hbpm-position",
  },
};

beforeEach(async () => {
  await truncateAllTables(prisma);
  for (const id of [OWNER, OTHER]) {
    await prisma.user.create({ data: { id, username: id, timezone: TZ } });
    invalidateUserTimezone(id);
  }
  await signIn(OWNER);
});

describe("starting and ending", () => {
  it("answers null, then the started week, and refuses a second one", async () => {
    expect(await getWeek()).toBeNull();
    const started = await startWeek();
    expect(started.status).toBe(201);
    expect(started.body.data.week).toMatchObject({
      status: "active",
      plannedDays: 7,
      startDay: today(),
      endDay: shiftDateKey(today(), 6),
      timeZone: TZ,
      morningHour: 7,
      eveningHour: 20,
      reminders: true,
      progress: { countedReadings: 0, plannedReadings: 24 },
      summary: {
        overall: { count: 0 },
        morning: { count: 0 },
        evening: { count: 0 },
        minReadings: 12,
        minPartReadings: 6,
      },
    });
    expect(started.body.data.week.days).toHaveLength(7);
    expect((await getWeek())?.id).toBe(started.body.data.week.id);

    const second = await startWeek({ ...START, startDay: "tomorrow" });
    expect(second.status).toBe(409);
    expect(second.body.meta.errorCode).toBe("bpHomeWeek.alreadyActive");
    expect(await prisma.bpHomeWeek.count()).toBe(1);
  });

  it("lets only one of several simultaneous starts through", async () => {
    const results = await Promise.all([1, 2, 3].map(() => startWeek()));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await prisma.bpHomeWeek.count()).toBe(1);
  });

  it("replays a repeated start", async () => {
    const first = await startWeek(START, "bpweek-key-1");
    const again = await startWeek(START, "bpweek-key-1");
    expect(again.status).toBe(first.status);
    expect(again.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(again.body.data.week.id).toBe(first.body.data.week.id);
  });

  it.each([
    ["an unknown start day", { startDay: "2027-01-04" }],
    ["a morning hour outside 4 to 11", { morningHour: 12 }],
    ["an evening hour outside 18 to 23", { eveningHour: 17 }],
    ["a missing answer", { reminders: undefined }],
  ])("refuses %s", async (_name, over) => {
    const res = await startWeek({ ...START, ...over });
    expect(res.status).toBe(422);
    expect(res.body.meta.errorCode).toBe("bpHomeWeek.invalid");
  });

  it("cancels once, repeats the answer and lets a new week begin", async () => {
    const { id } = (await startWeek()).body.data.week;
    const first = await cancelWeek(id);
    expect(first.status).toBe(200);
    expect(first.body.data.week.status).toBe("cancelled");
    const again = await cancelWeek(id);
    expect(again.status).toBe(200);
    expect(again.body.data.week).toEqual(first.body.data.week);
    expect(await getWeek()).toBeNull();
    expect((await startWeek()).status).toBe(201);
  });

  it("knows neither a finished nor another record's week", async () => {
    const id = await startedAWeekAgo();
    const over = await cancelWeek(id);
    expect(over.status).toBe(409);
    expect(over.body.meta.errorCode).toBe("bpHomeWeek.notActive");
    await signIn(OTHER);
    const foreign = await cancelWeek(id);
    expect(foreign.status).toBe(404);
    expect(foreign.body.meta.errorCode).toBe("bpHomeWeek.notFound");
    expect(await getWeek()).toBeNull();
  });

  it("shows a finished week for thirty days", async () => {
    const id = await startedAWeekAgo();
    const endedDaysAgo = (days: number) =>
      prisma.bpHomeWeek.update({
        where: { id },
        data: {
          startDay: dayKeyAsUtcMidnight(shiftDateKey(today(), -6 - days)),
        },
      });
    await endedDaysAgo(30);
    expect((await getWeek())?.status).toBe("completed");
    await endedDaysAgo(31);
    expect(await getWeek()).toBeNull();
  });
});

describe("the readings", () => {
  it("entered over the measurement route become the week's means", async () => {
    await startedAWeekAgo();
    await enterThreeDays();
    const week = await getWeek();
    expect(week?.status).toBe("completed");
    expect(week?.progress).toEqual({
      countedReadings: 12,
      plannedReadings: 24,
    });
    expect(week?.summary).toEqual(MEANS);
    expect(week?.days[0].morning.readings.map((r) => r.reason)).toEqual([
      "day_one",
      "day_one",
    ]);

    // A deleted reading leaves its pair, and the means, at once.
    const sys = week!.days[1].morning.readings[0].measurementId;
    await prisma.measurement.update({
      where: { id: sys },
      data: { deletedAt: new Date() },
    });
    const after = await getWeek();
    expect(after?.days[1].morning.state).toBe("missed");
    expect(after?.summary.overall).toEqual({ count: 10 });
    expect(after?.summary.morning).toEqual({ count: 4 });
  });

  it("leaves the comparison value out for a child", async () => {
    await prisma.user.update({
      where: { id: OWNER },
      data: { dateOfBirth: new Date(Date.now() - 12 * 366 * 86_400_000) },
    });
    await startedAWeekAgo();
    await enterThreeDays();
    const { summary } = (await getWeek())!;
    expect(summary.overall).toEqual(MEANS.overall);
    expect(summary).not.toHaveProperty("reference");
  });

  it("takes the day's one source, and a wristband never claims the day", async () => {
    await startedAWeekAgo();
    // Withings ranks above Apple Health for blood pressure by default.
    const rows = (
      source: "WITHINGS" | "APPLE_HEALTH",
      deviceType: string | null,
      index: number,
      clock: string,
      sys: number,
    ) =>
      (["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"] as const).map((type) => ({
        userId: OWNER,
        type,
        unit: "mmHg",
        value: type === "BLOOD_PRESSURE_SYS" ? sys : 80,
        source,
        deviceType,
        measuredAt: at(index, clock),
      }));
    await prisma.measurement.createMany({
      data: [
        ...rows("WITHINGS", null, 2, "07:00:00", 120),
        ...rows("WITHINGS", null, 2, "07:01:30", 122),
        ...rows("APPLE_HEALTH", null, 2, "07:03:00", 150),
        ...rows("WITHINGS", "band", 3, "07:00:00", 150),
        ...rows("APPLE_HEALTH", null, 3, "07:03:00", 120),
        ...rows("APPLE_HEALTH", null, 3, "07:04:30", 122),
      ],
    });
    const outcome = (await getWeek())!.days
      .slice(1, 3)
      .map((d) => d.morning.readings.map((r) => r.reason ?? r.counted));
    expect(outcome).toEqual([
      [true, true, "duplicate"],
      ["cuffless", true, true],
    ]);
  });
});

describe("backup and restore", () => {
  it.each(["disaster-recovery", "portable-export"] as const)(
    "a %s file brings the week back as it stood",
    async (purpose) => {
      await startedAWeekAgo();
      await enterThreeDays();
      const cancelled = await prisma.bpHomeWeek.create({
        data: {
          userId: OWNER,
          startDay: new Date("2026-03-02T00:00:00.000Z"),
          timeZone: "America/New_York",
          morningHour: 5,
          eveningHour: 22,
          reminders: false,
          cancelledAt: new Date("2026-03-04T12:00:00.000Z"),
        },
      });
      const before = await getWeek();
      const { payload } = await buildFullBackupPayload(prisma, OWNER, {
        purpose,
      });
      await prisma.bpHomeWeek.deleteMany({ where: { userId: OWNER } });
      await prisma.measurement.deleteMany({ where: { userId: OWNER } });
      expect(await getWeek()).toBeNull();

      const { id } = await prisma.dataBackup.create({
        data: {
          userId: OWNER,
          type: "BP_WEEK_ROUND_TRIP",
          data: encrypt(JSON.stringify(payload)),
        },
      });
      await restoreBackup({
        backup: await prisma.dataBackup.findUniqueOrThrow({
          where: { id },
          select: STORED_BACKUP_SELECT,
        }),
        actorUserId: OWNER,
        ipAddress: null,
        restoreInstanceSettings: false,
      });

      const after = await getWeek();
      expect(after?.summary).toEqual(MEANS);
      const withoutRowIds = (week: BpHomeWeekView | null) =>
        JSON.parse(
          JSON.stringify(week, (key, value) =>
            key === "measurementId" ? undefined : value,
          ),
        );
      expect(withoutRowIds(after)).toEqual(withoutRowIds(before));
      expect(
        await prisma.bpHomeWeek.findUnique({ where: { id: cancelled.id } }),
      ).toEqual(cancelled);
    },
  );
});

describe("the reminder", () => {
  it("goes out once a window and not once the pair is there", async () => {
    await startedAWeekAgo();
    const sent = vi
      .fn()
      .mockResolvedValue({ dispatched: true, channelsAttempted: 1 });
    const tick = (index: number, clock: string) =>
      runBpHomeWeekReminderTick(prisma, at(index, clock), { dispatch: sent });
    await tick(2, "07:06");
    await tick(2, "07:21");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0].metadata.bpHomeWeekSlot).toBe("morning");

    await enter(at(3, "07:00"), 128, 82);
    await enter(at(3, "07:02"), 128, 82);
    await tick(3, "07:06");
    expect(sent).toHaveBeenCalledTimes(1);
    await tick(3, "20:06");
    expect(sent).toHaveBeenCalledTimes(2);
  });
});

describe("the offer", () => {
  it("follows a notification, takes a no over the route and holds it", async () => {
    const now = new Date();
    const notify = (daysAgo: number) =>
      prisma.measurement.create({
        data: {
          userId: OWNER,
          type: "HYPERTENSION_EVENT",
          value: 1,
          unit: "event",
          source: "APPLE_HEALTH",
          measuredAt: new Date(now.getTime() - daysAgo * 86_400_000),
        },
      });
    const first = await notify(3);
    const key = await readBpWeekOffer(OWNER, now);
    expect(key).toBe(`bp_week_offer:${first.id}`);

    const { POST } = await import("@/app/api/daily/digest/dismiss/route");
    const res = await POST(
      post("http://localhost/api/daily/digest/dismiss", { itemKey: key }),
    );
    expect(res.status).toBe(200);
    await notify(1);
    expect(await readBpWeekOffer(OWNER, new Date())).toBeNull();
  });
});

describe("the doctor report", () => {
  const BP: ReportLeafId[] = ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"];
  /** A period that begins in the middle of the week. */
  const report = (leaves: ReportLeafId[]) =>
    collectDoctorReportData(
      OWNER,
      { start: at(4, "12:00"), end: new Date(), days: 4 },
      selectionFromLeaves(leaves),
    );

  beforeEach(async () => {
    await startedAWeekAgo();
    await enterThreeDays();
    const medication = await prisma.medication.create({
      data: {
        userId: OWNER,
        name: "Examplopril",
        dose: "10 mg",
        createdAt: at(1, "00:30"),
        startsOn: dayKeyAsUtcMidnight(START_KEY()),
        schedules: {
          create: [{ windowStart: "08:00", windowEnd: "09:00" }],
        },
        doseChanges: {
          create: [
            { effectiveFrom: at(1, "00:30"), doseValue: 5, doseUnit: "mg" },
          ],
        },
      },
      include: { schedules: true },
    });
    for (let index = 1; index <= 5; index += 1) {
      await prisma.medicationIntakeEvent.create({
        data: {
          userId: OWNER,
          medicationId: medication.id,
          scheduledFor: at(index, "08:00"),
          takenAt: at(index, "08:10"),
        },
      });
    }
  });

  it("reads the whole week, with the medicines of its seven days", async () => {
    const data = await report([
      ...BP,
      "MEDICATION_LIST",
      "MEDICATION_COMPLIANCE",
    ]);
    expect(data.bpHomeWeeks).toHaveLength(1);
    const [week] = data.bpHomeWeeks!;
    expect(week).toMatchObject({
      startDay: START_KEY(),
      status: "completed",
      progress: { countedReadings: 12, plannedReadings: 24 },
      summary: MEANS,
    });
    expect(week.medications).toEqual([
      { name: "Examplopril", dose: "5\u00a0mg", taken: 5, planned: 7 },
    ]);

    const means = observationsFromReportData(data).filter(
      (o) => o.code.coding?.[0]?.code === "96607-7",
    );
    expect(
      means.map((o) => o.component?.map((c) => c.valueQuantity?.value)),
    ).toEqual([
      [125, 80],
      [128, 82],
      [123, 78],
    ]);
    expect(means[0].effectivePeriod).toEqual({
      start: week.startDay,
      end: week.endDay,
    });
    expect(means[0].note?.[1].text).toBe(
      "Medication in this period: Examplopril 5\u00a0mg, taken 5 of 7",
    );
    expect(summariseForVisit(data)).toMatchObject({
      homeBloodPressureWeeks: [{ countedReadings: 12, overall: MEANS.overall }],
    });
  });

  it("names a medicine only where the list, and doses only where adherence is shared", async () => {
    expect((await report(BP)).bpHomeWeeks?.[0].medications).toEqual([]);
    expect(
      (await report([...BP, "MEDICATION_COMPLIANCE"])).bpHomeWeeks?.[0]
        .medications,
    ).toEqual([]);
    expect(
      (await report([...BP, "MEDICATION_LIST"])).bpHomeWeeks?.[0].medications,
    ).toEqual([{ name: "Examplopril", dose: "5\u00a0mg" }]);
  });

  it("needs both halves of the reading and leaves a cancelled week out", async () => {
    expect((await report(["BLOOD_PRESSURE_SYS"])).bpHomeWeeks).toBeNull();
    await prisma.bpHomeWeek.updateMany({ data: { cancelledAt: new Date() } });
    expect((await report(BP)).bpHomeWeeks).toBeNull();
  });
});
