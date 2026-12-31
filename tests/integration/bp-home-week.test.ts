/**
 * The guided home blood pressure week on the real path, against Postgres:
 * started over the route, readings entered over the measurement route, read
 * back, reminded, ended, exported and restored, and carried into the doctor
 * report and its FHIR bundle.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { contractExample } from "./contract-example";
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
import { fetchMeasurements } from "@/lib/withings/client";
import { syncUserMeasurements } from "@/lib/withings/sync";

vi.mock("@/lib/withings/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/withings/client")>()),
  fetchMeasurements: vi.fn(),
}));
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

// Noon, whenever the suite runs: the week's day changes at 04:00, the calendar
// day of `today()` at midnight.
beforeEach(async () => {
  const [year, month, day] = userDayKey(new Date(), TZ).split("-").map(Number);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(
    zonedWallClockToUtc({ year, month, day, hour: 12, minute: 0 }, TZ),
  );
  await truncateAllTables(prisma);
  for (const id of [OWNER, OTHER]) {
    await prisma.user.create({ data: { id, username: id, timezone: TZ } });
    invalidateUserTimezone(id);
  }
  await signIn(OWNER);
});
afterEach(() => {
  vi.useRealTimers();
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

  it("reads each window from one source, and a wristband never claims it", async () => {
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
        // A cuff through Apple Health in the morning, typed in the evening.
        ...rows("APPLE_HEALTH", "unknown", 4, "07:00:00", 120),
        ...rows("APPLE_HEALTH", "other", 4, "07:01:30", 122),
        // Two sources with a pair each: the account's order decides.
        ...rows("APPLE_HEALTH", null, 5, "07:00:00", 130),
        ...rows("WITHINGS", null, 5, "07:00:10", 120),
        ...rows("APPLE_HEALTH", null, 5, "07:01:30", 132),
        ...rows("WITHINGS", null, 5, "07:01:40", 122),
      ],
    });
    await enter(at(4, "19:30"), 124, 78);
    await enter(at(4, "19:32"), 122, 77);
    let week = (await getWeek())!;
    const outcome = (part: "morning" | "evening", index: number) =>
      week.days[index - 1][part].readings.map((r) => r.reason ?? r.counted);
    expect(outcome("morning", 2)).toEqual([true, true, "duplicate"]);
    expect(outcome("morning", 3)).toEqual(["cuffless", true, true]);
    expect(outcome("morning", 4)).toEqual([true, true]);
    expect(outcome("evening", 4)).toEqual([true, true]);
    expect(outcome("morning", 5)).toEqual([
      "duplicate",
      true,
      "duplicate",
      true,
    ]);
    expect(week.progress.countedReadings).toBe(10);

    await prisma.user.update({
      where: { id: OWNER },
      data: {
        sourcePriorityJson: { bloodPressure: ["APPLE_HEALTH", "WITHINGS"] },
      },
    });
    week = (await getWeek())!;
    expect(outcome("morning", 5)).toEqual([
      true,
      "duplicate",
      true,
      "duplicate",
    ]);
  });
});

/**
 * The same on a set clock: what depends on the hour, and the bodies the apps
 * check against (`contract-example.ts`). 4 January 2027 is a Monday.
 */
describe("on a set clock", () => {
  const clock = async (iso: string) => {
    vi.setSystemTime(new Date(iso));
    await signIn(OWNER);
  };
  const berlin = (day: string, time: string) => `2027-01-${day}T${time}+01:00`;
  const synced = (iso: string, sys: number, dia: number) =>
    prisma.measurement.createMany({
      data: (["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"] as const).map(
        (type) => ({
          userId: OWNER,
          type,
          unit: "mmHg",
          value: type === "BLOOD_PRESSURE_SYS" ? sys : dia,
          source: "APPLE_HEALTH" as const,
          deviceType: "unknown",
          measuredAt: new Date(iso),
        }),
      ),
    });
  const example = (name: string, kind: "request" | "response", body: unknown) =>
    contractExample(
      `measurements-blood-pressure-home-week.${name}`,
      kind,
      body,
    );
  const get = async (name: string) => {
    const week = await getWeek();
    example(name, "response", { data: { week }, error: null });
    return week;
  };

  it("walks a week from its start to its end", async () => {
    await clock(berlin("04", "19:00:00"));
    expect(await get("get-none")).toBeNull();
    example("post", "request", START);
    const started = await startWeek(START, "bpweek-example-1");
    expect(started.status).toBe(201);
    example("post", "response", started.body);
    const { id } = started.body.data.week;

    const again = await startWeek();
    expect(again.status).toBe(409);
    expect(again.body.meta.errorCode).toBe("bpHomeWeek.alreadyActive");
    example("post-already-active", "response", again.body);
    const invalid = { ...START, morningHour: 12 };
    const refused = await startWeek(invalid);
    expect(refused.status).toBe(422);
    example("post-invalid", "request", invalid);
    example("post-invalid", "response", refused.body);

    // Day 2: a synced cuff in the morning, typed readings in the evening.
    await clock(berlin("06", "07:01:10"));
    await synced(berlin("05", "07:00:00"), 128, 82);
    await synced(berlin("05", "07:02:00"), 126, 80);
    await enter(new Date(berlin("05", "19:30:00")), 124, 78, 64);
    await enter(new Date(berlin("05", "19:30:20")), 122, 78, 62);
    // Day 3: the first reading waits for its second.
    await enter(new Date(berlin("06", "07:00:30")), 130, 84, 66);
    const running = (await get("get-active-one"))!;
    expect(running.status).toBe("active");
    expect(running.dayIndexToday).toBe(3);
    expect(running.progress.countedReadings).toBe(4);
    expect(running.days[2].morning.state).toBe("one");
    expect(running.nextStep).toMatchObject({
      slot: "morning",
      after: new Date(berlin("06", "07:01:30")).toISOString(),
    });

    await clock(berlin("11", "09:00:00"));
    const few = (await get("get-completed-without-means"))!;
    expect(few.status).toBe("completed");
    expect(few.summary.overall).toEqual({ count: 4 });
    for (const day of ["06", "07"]) {
      for (const [index, time] of ["07:03:00", "07:05:00"].entries()) {
        const [ms, md] = MORNINGS[index];
        const [es, ed] = EVENINGS[index];
        await enter(new Date(berlin(day, time)), ms, md, 64);
        const evening = time.replace("07:", "20:");
        await enter(new Date(berlin(day, evening)), es, ed, 64);
      }
    }
    const full = (await get("get-completed-with-means"))!;
    expect(full.summary.overall.systolic).toBeDefined();
    expect(full.summary.reference).toEqual(MEANS.reference);

    const over = await cancelWeek(id);
    expect(over.status).toBe(409);
    example("id-cancel.post-not-active", "response", over.body);
    const unknown = await cancelWeek("cm0example0000000000000000");
    expect(unknown.status).toBe(404);
    example("id-cancel.post-not-found", "response", unknown.body);

    const next = await startWeek({ ...START, startDay: "tomorrow" });
    expect(next.status).toBe(201);
    const ended = await cancelWeek(next.body.data.week.id);
    expect(ended.body.data.week.status).toBe("cancelled");
    example("id-cancel.post", "response", ended.body);
  });

  it("at 01:00 today is still the evening before", async () => {
    await clock(berlin("04", "01:00:00"));
    const { week } = (await startWeek()).body.data;
    expect(week.startDay).toBe("2027-01-03");
    expect(week.dayIndexToday).toBe(1);
    await clock(berlin("04", "01:06:00"));
    await enter(new Date(berlin("04", "01:05:00")), 128, 82);
    const after = (await getWeek())!;
    expect(after.days[0].evening.state).toBe("one");
    expect(after.nextStep?.slot).toBe("evening");
    await cancelWeek(week.id);
    const next = await startWeek({ ...START, startDay: "tomorrow" });
    expect(next.body.data.week.startDay).toBe("2027-01-04");
  });

  /** The profile moves to another zone, over the settings' route. */
  const moveTo = async (timezone: string) => {
    const { PUT } = await import("@/app/api/auth/me/timezone/route");
    const res = await PUT(
      new NextRequest("http://localhost/api/auth/me/timezone", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone }),
      }),
    );
    expect(res.status).toBe(200);
  };
  const newYork = (day: string, time: string) => `2027-01-${day}T${time}-05:00`;

  it("follows a traveller to New York: windows, readings and reminders", async () => {
    await clock(berlin("04", "06:00:00"));
    await startWeek();
    await clock(berlin("05", "07:10:00"));
    await enter(new Date(berlin("05", "07:00:00")), 128, 82);
    await enter(new Date(berlin("05", "07:02:00")), 126, 80);
    await moveTo("America/New_York");
    const sent = vi
      .fn()
      .mockResolvedValue({ dispatched: true, channelsAttempted: 1 });
    const tick = (iso: string) => {
      vi.setSystemTime(new Date(iso));
      return runBpHomeWeekReminderTick(prisma, new Date(iso), {
        dispatch: sent,
      });
    };
    // 07:06 in Berlin is 01:06 here.
    await tick(newYork("06", "01:06:00"));
    expect(sent).not.toHaveBeenCalled();
    await tick(newYork("06", "07:06:00"));
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0].metadata.bpHomeWeekSlot).toBe("morning");

    await clock(newYork("06", "07:03:00"));
    expect((await getWeek())?.days[2].morning.state).toBe("open");
    await enter(new Date(newYork("06", "07:00:00")), 130, 84);
    await enter(new Date(newYork("06", "07:02:00")), 127, 82);
    const away = (await getWeek())!;
    expect(away.dayIndexToday).toBe(3);
    expect(away.days[2].morning.state).toBe("complete");
    // What was measured at home stays where it was.
    expect(away.days[1].morning.state).toBe("complete");
    expect(away.progress.countedReadings).toBe(4);
    await tick(newYork("06", "20:06:00"));
    expect(sent).toHaveBeenCalledTimes(2);

    // And back home nothing moves again.
    await clock(berlin("08", "12:00:00"));
    await moveTo(TZ);
    const home = (await getWeek())!;
    expect(home.days[2].morning.state).toBe("complete");
    expect(home.progress.countedReadings).toBe(4);
  });

  it("files a morning in Tokyo under the morning", async () => {
    await clock(berlin("04", "06:00:00"));
    await startWeek();
    await moveTo("Asia/Tokyo");
    await clock("2027-01-07T07:05:00+09:00");
    await enter(new Date("2027-01-07T07:00:00+09:00"), 128, 82);
    await enter(new Date("2027-01-07T07:02:00+09:00"), 126, 80);
    const week = (await getWeek())!;
    expect(week.dayIndexToday).toBe(4);
    expect(week.days[3].morning.state).toBe("complete");
    expect(week.days[2].evening.readings).toEqual([]);
    expect(week.summary.morning.count).toBe(2);
    expect(week.summary.evening.count).toBe(0);
  });

  /** Two readings two minutes apart, delivered now over one of the ways in. */
  const DELIVERIES: Record<string, (first: string) => Promise<void>> = {
    "a Withings sync": async (first) => {
      await prisma.withingsConnection.upsert({
        where: { userId: OWNER },
        create: {
          userId: OWNER,
          withingsUserId: "wu-bpweek",
          accessToken: encrypt("access"),
          refreshToken: encrypt("refresh"),
          tokenExpiresAt: new Date(Date.now() + 30 * 86_400_000),
          scope: "user.metrics",
        },
        update: {},
      });
      vi.mocked(fetchMeasurements).mockResolvedValue(
        [0, 120_000].flatMap((after) => {
          const measuredAt = new Date(new Date(first).getTime() + after);
          return [
            { type: "BLOOD_PRESSURE_SYS", value: 128, measuredAt },
            { type: "BLOOD_PRESSURE_DIA", value: 82, measuredAt },
          ];
        }),
      );
      expect(await syncUserMeasurements(OWNER, { fullSync: true })).toEqual({
        imported: 4,
        failed: false,
      });
    },
    "the batch route": async (first) => {
      const { POST } = await import("@/app/api/measurements/batch/route");
      const entries = [0, 120_000].flatMap((after) => {
        const at = new Date(new Date(first).getTime() + after).toISOString();
        return (["Systolic", "Diastolic"] as const).map((kind) => ({
          hkIdentifier: `HKQuantityTypeIdentifierBloodPressure${kind}`,
          value: kind === "Systolic" ? 128 : 82,
          unit: "mmHg",
          startDate: at,
          endDate: at,
          externalId: `uuid-${kind}-${at}`,
        }));
      });
      const res = await POST(
        post("http://localhost/api/measurements/batch", { entries }),
      );
      expect(res.status).toBe(200);
    },
    "the web form": async (first) => {
      for (const after of [0, 120_000]) {
        await enter(new Date(new Date(first).getTime() + after), 128, 82);
      }
    },
    "single readings": async (first) => {
      const { POST } = await import("@/app/api/measurements/route");
      for (const after of [0, 120_000]) {
        const measuredAt = new Date(
          new Date(first).getTime() + after,
        ).toISOString();
        for (const [type, value] of [
          ["BLOOD_PRESSURE_SYS", 128],
          ["BLOOD_PRESSURE_DIA", 82],
        ]) {
          const res = await POST(
            post("http://localhost/api/measurements", {
              type,
              value,
              measuredAt,
            }),
          );
          expect(res.status).toBe(201);
        }
      }
    },
    "a CSV import": async (first) => {
      const { POST } = await import("@/app/api/import/csv/route");
      const lines = [0, 120_000].map((after) => {
        const at = new Date(new Date(first).getTime() + after).toISOString();
        return [
          `BLOOD_PRESSURE_SYS,128,mmHg,${at}`,
          `BLOOD_PRESSURE_DIA,82,mmHg,${at}`,
        ].join("\n");
      });
      const res = await POST(
        new NextRequest("http://localhost/api/import/csv", {
          method: "POST",
          headers: { "content-type": "text/csv" },
          body: ["type,value,unit,measuredAt", ...lines].join("\n"),
        }),
      );
      expect((await res.json()).data.inserted).toBe(4);
    },
  };

  it.each(Object.keys(DELIVERIES))(
    "%s files a late reading by the zone it was taken in",
    async (way) => {
      const deliver = DELIVERIES[way];
      const counted = async () => {
        const week = (await getWeek())!;
        return week.days.flatMap((d) =>
          (["morning", "evening"] as const).flatMap((part) =>
            d[part].readings.length > 0
              ? [`${d.dayIndex} ${part} ${d[part].state}`]
              : [],
          ),
        );
      };
      await clock(berlin("04", "06:00:00"));
      await startWeek();
      // Measured at home on day 2, delivered after the flight.
      await clock(berlin("05", "12:00:00"));
      await moveTo("America/New_York");
      await clock(newYork("05", "20:00:00"));
      await deliver(berlin("05", "07:00:00"));
      expect(await counted()).toEqual(["2 morning complete"]);
      // Measured there on day 3, delivered there.
      await clock(newYork("06", "07:10:00"));
      await deliver(newYork("06", "07:00:00"));
      const both = ["2 morning complete", "3 morning complete"];
      expect(await counted()).toEqual(both);
      // Measured there on day 4, delivered after the flight home.
      await clock(newYork("07", "12:00:00"));
      await moveTo(TZ);
      await clock(berlin("08", "06:30:00"));
      await deliver(newYork("07", "07:00:00"));
      await clock(berlin("08", "07:10:00"));
      await deliver(berlin("08", "07:00:00"));
      const all = [...both, "4 morning complete", "5 morning complete"];
      expect(await counted()).toEqual(all);

      // Over for good: a later move does not touch the finished week, nor a
      // reading of it that arrives after that.
      await clock(berlin("12", "12:00:00"));
      await moveTo("Asia/Tokyo");
      await deliver(berlin("09", "07:00:00"));
      expect(await counted()).toEqual([...all, "6 morning complete"]);
    },
  );

  it("a week stays over once a newer one has begun", async () => {
    await clock(berlin("04", "06:00:00"));
    const older = (await startWeek()).body.data.week.id;
    await clock(berlin("10", "18:10:00"));
    await enter(new Date(berlin("10", "18:00:00")), 128, 82);
    await enter(new Date(berlin("10", "18:02:00")), 126, 80);
    const newer = (await startWeek()).body.data.week.id;
    expect(newer).toBeDefined();
    await prisma.measurement.updateMany({
      where: { userId: OWNER, measuredAt: new Date(berlin("10", "18:02:00")) },
      data: { deletedAt: new Date() },
    });

    await clock(berlin("10", "19:00:00"));
    const refused = await cancelWeek(older);
    expect(refused.status).toBe(409);
    expect(refused.body.meta.errorCode).toBe("bpHomeWeek.notActive");
    const statuses = async () =>
      (
        await collectDoctorReportData(
          OWNER,
          {
            start: new Date(berlin("04", "00:00:00")),
            end: new Date(),
            days: 7,
          },
          selectionFromLeaves(["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"]),
        )
      ).bpHomeWeeks?.map((week) => week.status);
    expect(await statuses()).toEqual(["active", "completed"]);

    // Ending the newer one does not wake the older one either.
    expect((await cancelWeek(newer)).status).toBe(200);
    expect(await statuses()).toEqual(["completed"]);
    expect(await getWeek()).toMatchObject({ id: older, status: "completed" });
    expect((await startWeek()).status).toBe(201);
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

    // A morning synced from a cuff does not set the typed evening aside.
    await prisma.measurement.createMany({
      data: ["07:00", "07:02"].flatMap((clock) =>
        (["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"] as const).map((type) => ({
          userId: OWNER,
          type,
          unit: "mmHg",
          value: type === "BLOOD_PRESSURE_SYS" ? 126 : 80,
          source: "APPLE_HEALTH" as const,
          measuredAt: at(4, clock),
        })),
      ),
    });
    await enter(at(4, "19:30"), 124, 78);
    await enter(at(4, "19:32"), 122, 77);
    await tick(4, "20:06");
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
            // Raised after the week, which is why the row says 10 mg.
            { effectiveFrom: new Date(), doseValue: 10, doseUnit: "mg" },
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

  it("prints no dose for a finished week once the dose may have changed", async () => {
    await prisma.medicationDoseChange.deleteMany({});
    // Untouched since before the week ended: the dose is the week's.
    await prisma.$executeRaw`UPDATE medications SET updated_at = ${at(2, "12:00")}`;
    const doses = async () =>
      (await report([...BP, "MEDICATION_LIST"])).bpHomeWeeks?.[0].medications;
    expect(await doses()).toEqual([{ name: "Examplopril", dose: "10 mg" }]);

    const { id } = await prisma.medication.findFirstOrThrow({});
    const { PUT } = await import("@/app/api/medications/[id]/route");
    const res = await PUT(
      new NextRequest(`http://localhost/api/medications/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dose: "20 mg" }),
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(200);
    expect(await doses()).toEqual([{ name: "Examplopril", dose: null }]);

    // A step recorded for after the week says nothing about it either.
    await prisma.medicationDoseChange.create({
      data: {
        medicationId: id,
        effectiveFrom: new Date(),
        doseValue: 20,
        doseUnit: "mg",
      },
    });
    expect(await doses()).toEqual([{ name: "Examplopril", dose: null }]);
  });

  it("keeps a medicine that was stopped after the week, not one stopped before", async () => {
    const stop = async (name: string) => {
      const { id } = await prisma.medication.findFirstOrThrow({
        where: { name },
      });
      const { PUT } = await import("@/app/api/medications/[id]/route");
      const res = await PUT(
        new NextRequest(`http://localhost/api/medications/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);
      return id;
    };
    // No dose of this one was ever logged; the pause alone dates its stop.
    await prisma.medication.create({
      data: {
        userId: OWNER,
        name: "Untracked",
        dose: "1 mg",
        trackIntake: false,
        createdAt: at(1, "00:30"),
        startsOn: dayKeyAsUtcMidnight(START_KEY()),
      },
    });
    const before = await prisma.medication.create({
      data: {
        userId: OWNER,
        name: "Stopped before",
        dose: "1 mg",
        createdAt: at(-20, "08:00"),
        startsOn: dayKeyAsUtcMidnight(shiftDateKey(START_KEY(), -21)),
      },
    });
    // Its course was over by itself; it was only put away later (#1952).
    await prisma.medication.create({
      data: {
        userId: OWNER,
        name: "Course over",
        dose: "1 mg",
        createdAt: at(1, "00:30"),
        startsOn: dayKeyAsUtcMidnight(START_KEY()),
        endsOn: dayKeyAsUtcMidnight(shiftDateKey(START_KEY(), 4)),
        trackIntake: false,
      },
    });
    await stop("Course over");
    await stop("Examplopril");
    await stop("Untracked");
    await stop("Stopped before");
    await prisma.medicationPauseEra.updateMany({
      where: { medicationId: before.id },
      data: { pausedAt: at(-3, "08:00") },
    });
    await prisma.medication.update({
      where: { id: before.id },
      data: { pausedAt: at(-3, "08:00") },
    });

    const data = await report([
      ...BP,
      "MEDICATION_LIST",
      "MEDICATION_COMPLIANCE",
    ]);
    const listed = data.bpHomeWeeks![0].medications;
    expect(listed).toHaveLength(3);
    expect(listed).toEqual(
      expect.arrayContaining([
        { name: "Examplopril", dose: "5\u00a0mg", taken: 5, planned: 7 },
        { name: "Untracked", dose: null },
        { name: "Course over", dose: null },
      ]),
    );
  });

  it("leaves out a medicine that was paused through the whole week", async () => {
    const paused = async (
      name: string,
      from: number,
      to: number | null,
      more: { active?: boolean; tracked?: boolean } = {},
    ) => {
      const { active = true, tracked = false } = more;
      const { id } = await prisma.medication.create({
        data: {
          userId: OWNER,
          name,
          dose: "1 mg",
          active,
          trackIntake: tracked,
          createdAt: at(-20, "08:00"),
          startsOn: dayKeyAsUtcMidnight(shiftDateKey(START_KEY(), -21)),
          // Set again when it was stopped after the week.
          pausedAt: active ? null : new Date(),
          pauseEras: {
            create: {
              userId: OWNER,
              pausedAt: at(from, "08:00"),
              resumedAt: to === null ? null : at(to, "08:00"),
            },
          },
          ...(tracked
            ? {
                schedules: {
                  create: [{ windowStart: "08:00", windowEnd: "09:00" }],
                },
              }
            : {}),
        },
      });
      return id;
    };
    await paused("Resumed since", -5, 8);
    await paused("Resumed since, scheduled", -5, 8, { tracked: true });
    await paused("Resumed and stopped since", -5, 8, { active: false });
    await paused("Resumed in the week", -5, 6);
    await paused("Paused in the week", 3, null);
    const taken = await paused("Taken all the same", -5, 8);
    const skipped = await paused("Skipped in the pause", -5, 8);
    await prisma.medicationIntakeEvent.createMany({
      data: [
        { medicationId: taken, takenAt: at(3, "08:10") },
        { medicationId: skipped, skipped: true },
      ].map((event) => ({
        userId: OWNER,
        scheduledFor: at(3, "08:00"),
        ...event,
      })),
    });

    const listed = [
      "Examplopril",
      "Paused in the week",
      "Resumed in the week",
      "Skipped in the pause",
      "Taken all the same",
    ];
    // The doses decide also where the report does not show them.
    for (const leaves of [
      [...BP, "MEDICATION_LIST" as const],
      [...BP, "MEDICATION_LIST" as const, "MEDICATION_COMPLIANCE" as const],
    ]) {
      const [week] = (await report(leaves)).bpHomeWeeks!;
      expect(week.medications.map((m) => m.name).sort()).toEqual(listed);
      expect(week.medications.filter((m) => m.planned === 0)).toEqual([]);
    }
  });

  it("prints no dose count where none was due", async () => {
    await prisma.medication.create({
      data: {
        userId: OWNER,
        name: "Due on another day",
        dose: "1 mg",
        createdAt: at(7, "12:00"),
        startsOn: dayKeyAsUtcMidnight(shiftDateKey(START_KEY(), 6)),
        schedules: {
          create: [{ windowStart: "08:00", windowEnd: "09:00" }],
        },
        pauseEras: {
          create: {
            userId: OWNER,
            pausedAt: at(7, "00:00"),
            resumedAt: at(8, "08:00"),
          },
        },
      },
    });
    const [week] = (
      await report([...BP, "MEDICATION_LIST", "MEDICATION_COMPLIANCE"])
    ).bpHomeWeeks!;
    const row = week.medications.find((m) => m.name === "Due on another day");
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty("planned");
    expect(row).not.toHaveProperty("taken");
  });

  it("needs both halves of the reading and leaves a cancelled week out", async () => {
    expect((await report(["BLOOD_PRESSURE_SYS"])).bpHomeWeeks).toBeNull();
    await prisma.bpHomeWeek.updateMany({ data: { cancelledAt: new Date() } });
    expect((await report(BP)).bpHomeWeeks).toBeNull();
  });
});
