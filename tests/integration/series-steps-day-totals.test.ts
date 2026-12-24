/**
 * `dayTotals` on `GET /api/measurements/series?kind=steps`: the day's steps as
 * the server decides them, against Postgres.
 *
 * A client that adds the rows of `points` per day can get another number: the
 * points start in the middle of the first day, and the client files them by its
 * own clock. `dayTotals` is the rule the "per day" chart follows: whole local
 * days, one source per day in the person's order, a reading's own zone first.
 *
 * The clock stands on the Monday after the 25-hour Sunday in Berlin, so a day
 * taken as 24 hours would move the last reading of that Sunday. All data
 * invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getSeries } from "@/app/api/measurements/series/route";
import type {
  MeasurementSource,
  MeasurementType,
  User,
} from "@/generated/prisma/client";
import { readPeriodValues } from "@/lib/analytics/period-values";
import { readDailySeries } from "@/lib/measurements/daily-series-read";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
/** 11:00 on Monday in Berlin; Sunday the 25th had 25 hours. */
const NOW = new Date("2026-10-26T10:00:00.000Z");
const LADDER = { steps: ["GARMIN", "APPLE_HEALTH"] };

interface Series {
  kind: string;
  points: Array<{ at: string; value: number }>;
  dayTotals?: Array<{ day: string; value: number; source: string }>;
  change: { from: number; to: number; delta: number } | null;
}

let owner: User;
let auth: RouteAuth;

async function add(
  at: string,
  value: number,
  source: MeasurementSource,
  extra: { timeZone?: string; type?: MeasurementType } = {},
) {
  await prisma.measurement.create({
    data: {
      userId: owner.id,
      type: "ACTIVITY_STEPS",
      unit: "steps",
      value,
      source,
      measuredAt: new Date(at),
      externalId: `${source}-${at}`,
      ...extra,
    },
  });
}

const read = <T>(query: Record<string, string | number>) =>
  callRoute<T>(getSeries, {
    method: "GET",
    route: "/api/measurements/series",
    query,
    auth,
  });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  await truncateAllTables(prisma);
  owner = await makeUser({ timezone: TZ, sourcePriorityJson: LADDER });
  auth = await makeSession(owner);
});

afterEach(() => {
  vi.useRealTimers();
});

async function seedWeekend() {
  // Friday, inside the rolling window of `points` but before the first of the
  // three local days: 23:30 in Berlin.
  await add("2026-10-23T21:30:00.000Z", 999, "APPLE_HEALTH");
  // Saturday, half an hour past midnight in Berlin (still Friday in UTC).
  await add("2026-10-23T22:30:00.000Z", 400, "APPLE_HEALTH");
  // Sunday from two sources. The watch ranks first; the phone is not added.
  await add("2026-10-25T09:00:00.000Z", 3_000, "APPLE_HEALTH");
  await add("2026-10-25T12:00:00.000Z", 5_000, "GARMIN");
  // 23:30 on Sunday, in the day's 25th hour.
  await add("2026-10-25T22:30:00.000Z", 100.6, "GARMIN");
  // Taken while travelling: Monday in Berlin, Sunday evening where it was.
  await add("2026-10-25T23:30:00.000Z", 40, "GARMIN", {
    timeZone: "America/New_York",
  });
  // Monday so far, only the phone.
  await add("2026-10-26T07:00:00.000Z", 700, "APPLE_HEALTH");
  await add("2026-10-26T09:00:00.000Z", 500, "APPLE_HEALTH");
}

/** The per-day chart's rows for the last `days` local days. */
async function chartDays(days: number, priorityJson: unknown) {
  const { dayStart } = localDayWindow(
    shiftDateKey(userDayKey(NOW, TZ), 1 - days),
    TZ,
  );
  const rows = await readDailySeries({
    userId: owner.id,
    type: "ACTIVITY_STEPS",
    from: dayStart,
    to: NOW,
    priorityJson,
    timeZone: TZ,
  });
  return rows
    .map((row) => ({
      day: userDayKey(new Date(row.measuredAt), TZ),
      value: Math.round(row.value),
    }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

describe("GET /api/measurements/series?kind=steps dayTotals", () => {
  it("gives whole local days, one source per day, oldest first", async () => {
    await seedWeekend();
    const { status, data } = await read<Series>({ kind: "steps", days: 3 });
    expect(status).toBe(200);
    expect(data.dayTotals).toEqual([
      { day: "2026-10-24", value: 400, source: "APPLE_HEALTH" },
      { day: "2026-10-25", value: 5_141, source: "GARMIN" },
      { day: "2026-10-26", value: 1_200, source: "APPLE_HEALTH" },
    ]);
    // The raw points still reach back into Friday, as they did before.
    expect(data.points[0]).toMatchObject({ value: 999 });
  });

  it("states the change between finished days, not against the running one", async () => {
    await seedWeekend();
    const { data } = await read<Series>({ kind: "steps", days: 3 });
    // Saturday against Sunday. Monday morning stands in `dayTotals` only.
    expect(data.change).toMatchObject({ from: 400, to: 5_141, delta: 4_741 });
    expect((await read<Series>({ kind: "steps", days: 2 })).data.change).toBe(
      null,
    );
  });

  it("does not let a 0 of the preferred source hide what another counted", async () => {
    const phoneFirst = { steps: ["APPLE_HEALTH", "GARMIN"] };
    await prisma.user.update({
      where: { id: owner.id },
      data: { sourcePriorityJson: phoneFirst },
    });
    const at = (day: string) => `2026-10-${day}T12:00:00.000Z`;
    await add(at("23"), 0, "APPLE_HEALTH");
    await add(at("23"), 8_000, "GARMIN");
    await add(at("24"), 300, "APPLE_HEALTH");
    await add(at("24"), 9_000, "GARMIN");
    await add(at("25"), 0, "APPLE_HEALTH");
    const { data } = await read<Series>({ kind: "steps", days: 4 });
    expect(data.dayTotals).toEqual([
      { day: "2026-10-23", value: 8_000, source: "GARMIN" },
      { day: "2026-10-24", value: 300, source: "APPLE_HEALTH" },
      { day: "2026-10-25", value: 0, source: "APPLE_HEALTH" },
    ]);
    expect(await chartDays(4, phoneFirst)).toEqual(
      data.dayTotals?.map(({ day, value }) => ({ day, value })),
    );
  });

  it("shows the day the person is already on after a flight east", async () => {
    // Sunday 21:00 in New York, the profile's zone; Monday 10:00 in Tokyo.
    await prisma.user.update({
      where: { id: owner.id },
      data: { timezone: "America/New_York" },
    });
    vi.setSystemTime(new Date("2026-10-26T01:00:00.000Z"));
    const tokyo = { timeZone: "Asia/Tokyo" };
    await add("2026-10-23T18:00:00.000Z", 2_000, "APPLE_HEALTH");
    await add("2026-10-24T18:00:00.000Z", 4_000, "APPLE_HEALTH");
    await add("2026-10-26T00:30:00.000Z", 900, "APPLE_HEALTH", tokyo);
    // Dated on a day that has not begun anywhere near the reading.
    await add("2026-10-27T00:30:00.000Z", 77, "APPLE_HEALTH", tokyo);
    const { data } = await read<Series>({ kind: "steps", days: 3 });
    expect(data.dayTotals).toEqual([
      { day: "2026-10-24", value: 4_000, source: "APPLE_HEALTH" },
      { day: "2026-10-26", value: 900, source: "APPLE_HEALTH" },
    ]);
    // Still three days, and Monday in Tokyo is not over.
    expect(data.change).toBeNull();
    expect(
      (await read<Series>({ kind: "steps", days: 4 })).data.dayTotals,
    ).toHaveLength(3);
  });

  it("does not call a day finished that still runs where the person is", async () => {
    // Monday 00:30 in Berlin, the profile's zone; Sunday 19:30 in New York.
    vi.setSystemTime(new Date("2026-10-25T23:30:00.000Z"));
    const newYork = { timeZone: "America/New_York" };
    await add("2026-10-23T16:00:00.000Z", 8_000, "GARMIN", newYork);
    await add("2026-10-24T16:00:00.000Z", 9_000, "GARMIN", newYork);
    await add("2026-10-25T16:00:00.000Z", 900, "GARMIN", newYork);
    const { data } = await read<Series>({ kind: "steps", days: 4 });
    expect(data.dayTotals?.at(-1)).toMatchObject({
      day: "2026-10-25",
      value: 900,
    });
    expect(data.change).toMatchObject({ from: 8_000, to: 9_000, delta: 1_000 });
    // The averages over finished days read the same rule.
    const now = Date.now();
    const finished = await readPeriodValues(
      owner.id,
      "ACTIVITY_STEPS",
      now - 7 * 86_400_000,
      now,
      { now },
    );
    expect(finished?.points.map((p) => p.value)).toEqual([8_000, 9_000]);
  });

  it("equals the per-day chart", async () => {
    await seedWeekend();
    const { data } = await read<Series>({ kind: "steps", days: 3 });
    expect(await chartDays(3, LADDER)).toEqual(
      data.dayTotals?.map(({ day, value }) => ({ day, value })),
    );
  });

  it("covers today alone for one day, and leaves out a day without a reading", async () => {
    await add("2026-10-21T09:00:00.000Z", 2_000, "APPLE_HEALTH");
    await add("2026-10-26T07:00:00.000Z", 700, "APPLE_HEALTH");
    const today = { day: "2026-10-26", value: 700, source: "APPLE_HEALTH" };
    expect(
      (await read<Series>({ kind: "steps", days: 1 })).data.dayTotals,
    ).toEqual([today]);
    expect(
      (await read<Series>({ kind: "steps", days: 7 })).data.dayTotals,
    ).toEqual([
      { day: "2026-10-21", value: 2_000, source: "APPLE_HEALTH" },
      today,
    ]);
  });

  it("is an empty list without steps, and absent on every other kind", async () => {
    await add("2026-10-26T06:00:00.000Z", 80, "WITHINGS", { type: "WEIGHT" });
    const { data } = await read<{ series: Series[] }>({
      kinds: "weight,steps",
      days: 30,
    });
    const [weight, steps] = data.series;
    expect(weight.points).toHaveLength(1);
    expect(weight).not.toHaveProperty("dayTotals");
    expect(steps.kind).toBe("steps");
    expect(steps.dayTotals).toEqual([]);
  });
});
