/**
 * v1.39.4 — the chart's "All" range means one thing at every history length.
 *
 * A long history is served from the WEEK or MONTH rollup tier, a short one,
 * a coverage miss and everything before the rollups begin from the live
 * table. The chart folds whatever arrives into the average day of each week
 * (a range up to two years) or month (longer). Seeded with real rows and
 * folded through the real rollup writer, a fully covered week or month must
 * read the same average day on every path: for steps the average daily total,
 * for a level the average of its days. Before, a MONTH-tier month of steps read
 * as the month's total, about thirty times the same month served by days.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { readDailySeries } from "@/lib/measurements/daily-series-read";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { bucketTimeSeries } from "@/lib/charts/bucket-time-series";
import type { MeasurementType } from "@/generated/prisma/client";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localHmAsUtc, startOfLocalDayKey } from "@/lib/tz/local-day";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const TZ = "America/Los_Angeles";
const DAY_MS = 86_400_000;
const NOW = new Date("2026-09-20T17:00:00.000Z");
/** The week and the month every history below covers fully. */
const WEEK = { from: "2026-06-08", to: "2026-06-14" };
const MONTH = { from: "2026-06-01", to: "2026-06-30" };

let seq = 0;
async function seedUser(timezone = TZ) {
  seq += 1;
  return getPrismaClient().user.create({
    data: {
      username: `chart-all-${seq}`,
      email: `chart-all-${seq}@example.test`,
      role: "USER",
      timezone,
    },
  });
}

/**
 * `days` days ending yesterday, at 18:00 UTC (11:00 in Los Angeles, the same
 * calendar day in both). Steps come as two rows a day; the level as one or
 * two readings, so a reading-weighted mean would differ from a day-weighted
 * one.
 */
function history(days: number) {
  const rows: Array<{ type: MeasurementType; value: number; at: Date }> = [];
  const end = Date.parse("2026-09-19T18:00:00.000Z");
  for (let i = 0; i < days; i += 1) {
    const at = new Date(end - i * DAY_MS);
    const steps = 6_000 + ((i * 37) % 5_000);
    rows.push({ type: "ACTIVITY_STEPS", value: steps - 1_000, at });
    rows.push({
      type: "ACTIVITY_STEPS",
      value: 1_000,
      at: new Date(at.getTime() + 60_000),
    });
    rows.push({ type: "PULSE", value: 60 + (i % 9), at });
    if (i % 3 === 0) {
      rows.push({
        type: "PULSE",
        value: 90,
        at: new Date(at.getTime() + 120_000),
      });
    }
  }
  return rows;
}

/** The average day of a period straight from the seeded rows. */
function expectedAverageDay(
  rows: ReturnType<typeof history>,
  type: MeasurementType,
  period: { from: string; to: string },
): number {
  const byDay = new Map<string, number[]>();
  for (const r of rows) {
    if (r.type !== type) continue;
    const day = r.at.toISOString().slice(0, 10);
    if (day < period.from || day > period.to) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), r.value]);
  }
  const perDay = [...byDay.values()].map((values) =>
    type === "ACTIVITY_STEPS"
      ? values.reduce((s, v) => s + v, 0)
      : values.reduce((s, v) => s + v, 0) / values.length,
  );
  return perDay.reduce((s, v) => s + v, 0) / perDay.length;
}

/** The chart's point for `period`, folded at the bucket the range shows. */
async function chartPoint(
  userId: string,
  type: MeasurementType,
  bucket: "week" | "month",
  period: { from: string },
) {
  const rows = await readDailySeries({
    userId,
    type,
    from: new Date(NOW.getTime() - 3_650 * DAY_MS),
    to: NOW,
    priorityJson: null,
    timeZone: TZ,
  });
  const points = bucketTimeSeries(
    rows.map((row) => ({
      timestamp: dayKeyAsUtcMidnight(userDayKey(new Date(row.measuredAt), TZ)),
      values: { v: row.value },
    })),
    { bucket, weekStart: 1 },
  ).points;
  const point = points.find(
    (p) => new Date(p.timestamp).toISOString().slice(0, 10) === period.from,
  );
  return point?.values.v;
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("chart All range — one quantity at every history length", () => {
  it.each([
    ["days (a short history)", 200],
    ["weeks (one to two years)", 500],
    ["months (a long history)", 900],
  ])(
    "reads the same average day for a period served by %s, and by the live table",
    async (_label, days) => {
      const user = await seedUser();
      const rows = history(days);
      await getPrismaClient().measurement.createMany({
        data: rows.map((r) => ({
          userId: user.id,
          type: r.type,
          value: r.value,
          unit: r.type === "PULSE" ? "bpm" : "count",
          source: "APPLE_HEALTH" as const,
          measuredAt: r.at,
        })),
      });
      await recomputeUserRollups(user.id, {
        from: new Date(NOW.getTime() - (days + 40) * DAY_MS),
        to: NOW,
      });

      // The chart folds a span over two years into months, else weeks.
      const bucket = days > 730 ? "month" : "week";
      const period = bucket === "month" ? MONTH : WEEK;
      for (const type of ["ACTIVITY_STEPS", "PULSE"] as const) {
        const expected = expectedAverageDay(rows, type, period);
        const tier = await chartPoint(user.id, type, bucket, period);
        expect(tier, `${type} from the tier`).toBeCloseTo(expected, 6);
      }

      // A coverage miss serves the live table's days instead.
      if (days <= 365) {
        await getPrismaClient().measurementRollup.deleteMany({
          where: { userId: user.id },
        });
        for (const type of ["ACTIVITY_STEPS", "PULSE"] as const) {
          const live = await chartPoint(user.id, type, bucket, period);
          expect(live, `${type} from the live table`).toBeCloseTo(
            expectedAverageDay(rows, type, period),
            6,
          );
        }
      }
    },
  );
});

/** Fold what production folds: the DAY tier of the last five years only. */
async function seedAndFold(userId: string, rows: ReturnType<typeof history>) {
  await getPrismaClient().measurement.createMany({
    data: rows.map((r) => ({
      userId,
      type: r.type,
      value: r.value,
      unit: r.type === "ACTIVITY_STEPS" ? "count" : "bpm",
      source: "APPLE_HEALTH" as const,
      measuredAt: r.at,
    })),
  });
  await recomputeUserRollups(userId, { to: NOW });
}

describe("chart All range: one quantity on both sides of the rollups' start", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the average day before, across and after the five-year boundary", async () => {
    const user = await seedUser();
    // Uneven readings per day on a level that is not folded by hours, so a
    // reading-weighted mean differs from a day-weighted one.
    const rows = history(2_600).map((r) =>
      r.type === "PULSE"
        ? { ...r, type: "RESTING_HEART_RATE" as MeasurementType }
        : r,
    );
    await seedAndFold(user.id, rows);
    const first = await getPrismaClient().measurementRollup.aggregate({
      where: { userId: user.id, granularity: "DAY" },
      _min: { bucketStart: true },
    });
    const boundary = first._min.bucketStart!.toISOString().slice(0, 7);
    expect(boundary).toBe("2021-09");

    for (const type of ["ACTIVITY_STEPS", "RESTING_HEART_RATE"] as const) {
      // The month before the rollups, the one they begin inside, and two after.
      for (const month of ["2020-06", boundary, "2021-10", "2026-06"]) {
        const period = { from: `${month}-01`, to: `${month}-31` };
        const point = await chartPoint(user.id, type, "month", period);
        expect(point, `${type} ${month}`).toBeCloseTo(
          expectedAverageDay(rows, type, period),
          6,
        );
      }
    }
  });

  it("reads one source alone as the average day of its weeks too", async () => {
    const user = await seedUser();
    const rows = history(500);
    await seedAndFold(user.id, rows);
    const series = await readDailySeries({
      userId: user.id,
      type: "ACTIVITY_STEPS",
      from: new Date(NOW.getTime() - 3_650 * DAY_MS),
      to: NOW,
      priorityJson: null,
      timeZone: TZ,
      sourceEq: "APPLE_HEALTH",
    });
    const week = series.find(
      (row) => userDayKey(new Date(row.measuredAt), TZ) === WEEK.from,
    );
    expect(week?.value).toBeCloseTo(
      expectedAverageDay(rows, "ACTIVITY_STEPS", WEEK),
      6,
    );
  });

  it("steps up by the history a grant opens, not by the readiness it hides", async () => {
    // Two years of stored readiness behind a week from a device: a guest who
    // may read the device alone gets its days, not weeks.
    const user = await seedUser();
    const at = (daysAgo: number) =>
      new Date(Date.parse("2026-09-19T18:00:00.000Z") - daysAgo * DAY_MS);
    await getPrismaClient().measurement.createMany({
      data: [
        ...Array.from({ length: 7 }, (_, i) => ({
          source: "WHOOP" as const,
          measuredAt: at(i),
        })),
        { source: "COMPUTED" as const, measuredAt: at(3) },
        { source: "COMPUTED" as const, measuredAt: at(700) },
      ].map((row, i) => ({
        ...row,
        userId: user.id,
        type: "RECOVERY_SCORE" as const,
        value: row.source === "WHOOP" ? 50 + i : 99,
        unit: "%",
      })),
    });
    const series = await readDailySeries({
      userId: user.id,
      type: "RECOVERY_SCORE",
      from: new Date(NOW.getTime() - 3_650 * DAY_MS),
      to: NOW,
      priorityJson: null,
      timeZone: TZ,
      withoutReadiness: true,
    });
    expect(series.map((row) => row.value).sort()).toEqual([
      50, 51, 52, 53, 54, 55, 56,
    ]);
  });
});

/** Readings the served rows were folded from, added up. */
async function countedReadings(userId: string, from: Date): Promise<number> {
  const rows = await readDailySeries({
    userId,
    type: "WEIGHT",
    from,
    to: NOW,
    priorityJson: null,
  });
  return rows.reduce((sum, row) => sum + (row.count ?? 0), 0);
}

describe("chart All range: every reading counts once", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The rollups are cut at UTC midnight. Early hours east of UTC and evenings
  // west of it lie between that midnight and the local one.
  it.each([
    ["Pacific/Auckland", 7, 0],
    ["Europe/Berlin", 0, 30],
    ["America/Los_Angeles", 20, 0],
  ])("where the rollups begin, in %s at %i:%i", async (zone, hour, minute) => {
    const user = await seedUser(zone);
    const today = userDayKey(NOW, zone);
    const days = 2_000;
    await seedAndFold(
      user.id,
      Array.from({ length: days }, (_, i) => ({
        type: "WEIGHT" as MeasurementType,
        value: 80,
        at: localHmAsUtc(
          startOfLocalDayKey(shiftDateKey(today, i - days), zone),
          zone,
          hour,
          minute,
        ),
      })),
    );
    const from = new Date(NOW.getTime() - 3_650 * DAY_MS);
    expect(await countedReadings(user.id, from)).toBe(days);
  });

  it("in a window that starts inside a month", async () => {
    const user = await seedUser();
    await seedAndFold(
      user.id,
      ["2023-06-20", "2023-07-10", "2026-09-01"].map((day) => ({
        type: "WEIGHT" as MeasurementType,
        value: 80,
        at: new Date(`${day}T18:00:00.000Z`),
      })),
    );
    const from = new Date("2023-06-05T00:00:00.000Z");
    expect(await countedReadings(user.id, from)).toBe(3);
  });

  it("serves both sides of blood pressure on the same instants for a part of the day", async () => {
    const user = await seedUser();
    const evening = Date.parse("2026-09-20T03:00:00.000Z");
    const row = (type: MeasurementType, value: number, daysAgo: number) => ({
      type,
      value,
      at: new Date(evening - daysAgo * DAY_MS),
    });
    await seedAndFold(user.id, [
      ...Array.from({ length: 60 }, (_, i) => [
        row("BLOOD_PRESSURE_SYS", 120, i),
        row("BLOOD_PRESSURE_DIA", 80, i),
      ]).flat(),
      // One old systolic value without its partner.
      row("BLOOD_PRESSURE_SYS", 120, 420),
    ]);
    const instants = async (type: MeasurementType) =>
      (
        await readDailySeries({
          userId: user.id,
          type,
          from: new Date(NOW.getTime() - 3_650 * DAY_MS),
          to: NOW,
          priorityJson: null,
          partOfDay: "evening",
        })
      ).map((r) => r.measuredAt);
    const diastolic = await instants("BLOOD_PRESSURE_DIA");
    expect(diastolic.length).toBeGreaterThan(5);
    expect((await instants("BLOOD_PRESSURE_SYS")).slice(1)).toEqual(diastolic);
  });
});

describe("chart All range: a day is the person's local day", () => {
  // Evenings west of UTC sit on the next UTC day, and past UTC+11 a UTC day is
  // stamped onto the next local one.
  it.each([
    ["America/Los_Angeles", 20, 0, 60],
    ["Europe/Berlin", 0, 30, 60],
    ["Pacific/Auckland", 20, 0, 60],
    // The longest history still served by days: none of them may be missing.
    ["America/Los_Angeles", 20, 0, 366],
  ])("in %s at %i:%i over %i days", async (zone, hour, minute, days) => {
    const user = await seedUser(zone);
    const today = userDayKey(NOW, zone);
    const expected = Array.from({ length: days }, (_, i) => ({
      day: shiftDateKey(today, i - days),
      value: 1_000 + i,
    }));
    await seedAndFold(
      user.id,
      expected.map(({ day, value }) => ({
        type: "ACTIVITY_STEPS" as MeasurementType,
        value,
        at: localHmAsUtc(startOfLocalDayKey(day, zone), zone, hour, minute),
      })),
    );
    const read = async (windowDays: number, partOfDay?: "evening") =>
      (
        await readDailySeries({
          userId: user.id,
          type: "ACTIVITY_STEPS",
          from: new Date(NOW.getTime() - windowDays * DAY_MS),
          to: NOW,
          priorityJson: null,
          partOfDay,
        })
      ).map((row) => ({
        day: userDayKey(new Date(row.measuredAt), zone),
        value: row.value,
      }));

    const all = await read(3_650);
    expect(all).toEqual(expected);
    // The 30-day tab shows the same days with the same values.
    const month = await read(30);
    expect(all.slice(-month.length)).toEqual(month);
    // So does a part of the day while the history is short; past a year it
    // folds into weeks.
    if (hour === 20 && days < 365) {
      const evenings = await read(3_650, "evening");
      expect(evenings.length).toBe(days);
    }
  });
});
