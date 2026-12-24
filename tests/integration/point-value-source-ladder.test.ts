/**
 * A metric's point value reads the one headline rule on every surface: of the
 * latest day, the reading of the source the person's ladder puts first. Two
 * scales report the same day here; the newest row is the second-ranked one.
 * The dashboard tile (`readLatestCanonical`), the summary's latest read
 * (`readLatestEver`'s canonical arm), the summary's sparkline point for the
 * day (`readSparkBuckets`) and the rows the Coach and the insight
 * features read (`readNewestRowsPerType` with `ladder`) must all agree. So
 * must the thirty-day mean of the tile and the comparison block's, the BMI
 * series, and the rows of one source that two devices write.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import {
  readLatestEver,
  readSparkBuckets,
} from "@/lib/dashboard/summary-reads";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";
import { readNewestRowsPerType } from "@/lib/measurements/newest-per-type";
import { readWindowMeans } from "@/lib/analytics/window-means";
import {
  buildComparisonSnapshotForUser,
  canonicalWindowAverage,
} from "@/lib/insights/comparison-snapshot";
import { computeBmi } from "@/lib/insights/derived/bmi";

const prisma = getPrismaClient();
const USER = "point-value-source-ladder";
const PRIORITY = {
  metricPriority: { weight: ["WITHINGS", "APPLE_HEALTH"] },
};

beforeAll(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER, username: USER, sourcePriorityJson: PRIORITY },
  });
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const at = (h: number) => new Date(day.getTime() + h * 3_600_000);
  await prisma.measurement.createMany({
    data: [
      {
        userId: USER,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        source: "WITHINGS",
        measuredAt: at(1),
      },
      // Newer, but from the source the ladder ranks second.
      {
        userId: USER,
        type: "WEIGHT",
        value: 83,
        unit: "kg",
        source: "APPLE_HEALTH",
        measuredAt: at(2),
      },
    ],
  });
  await recomputeUserRollups(USER, { granularities: ["DAY"] });
});

describe("a point value reads the headline rule", () => {
  it("names the tile's figure in the summary's latest read", async () => {
    const [tile] = await readLatestCanonical(USER, PRIORITY, null, ["WEIGHT"]);
    expect(Number(tile.value)).toBe(80);
    const [summary] = await readLatestEver(prisma, USER, ["WEIGHT"], null, {
      priorityJson: PRIORITY,
    });
    expect(Number(summary.value)).toBe(Number(tile.value));
    // Without the arm the read is the newest row of any source.
    const [plain] = await readLatestEver(prisma, USER, ["WEIGHT"]);
    expect(Number(plain.value)).toBe(83);
  });

  it("keeps only the ladder's source in the rows the Coach and features read", async () => {
    const { rows } = await readNewestRowsPerType(USER, ["WEIGHT"], {
      perTypeCap: 10,
      ladder: { priorityJson: PRIORITY, timeZone: "UTC" },
    });
    expect(rows.map((r) => [r.source, r.value])).toEqual([["WITHINGS", 80]]);
    const { rows: raw } = await readNewestRowsPerType(USER, ["WEIGHT"], {
      perTypeCap: 10,
    });
    expect(raw).toHaveLength(2);
  });

  it("ends the summary's sparkline on one point per day, the ladder's source", async () => {
    const spark = await readSparkBuckets(prisma, USER, ["WEIGHT"], 7, PRIORITY);
    expect(spark.map((r) => r.value)).toEqual([80]);
  });
});

describe("a day one source counted nothing on", () => {
  const id = "point-value-empty-day";
  const PHONE_FIRST = {
    metricPriority: { steps: ["APPLE_HEALTH", "GARMIN"] },
  };
  const at = (h: number) => new Date(Date.UTC(2026, 9, 26, h));
  type Row = ["APPLE_HEALTH" | "GARMIN" | "MANUAL", number, number];

  /** Every headline reader's steps, and the sparkline's point for the day. */
  async function headlines(rows: Row[], type: "ACTIVITY_STEPS" | "FALL_COUNT") {
    await prisma.user.deleteMany({ where: { id } });
    await prisma.user.create({
      data: { id, username: id, sourcePriorityJson: PHONE_FIRST },
    });
    await prisma.measurement.createMany({
      data: rows.map(([source, hour, value]) => ({
        userId: id,
        type,
        value,
        unit: "count",
        source,
        measuredAt: at(hour),
      })),
    });
    await recomputeUserRollups(id, { granularities: ["DAY"] });
    const [tile] = await readLatestCanonical(id, PHONE_FIRST, null, [type]);
    const [card] = await readLatestEver(prisma, id, [type], null, {
      priorityJson: PHONE_FIRST,
    });
    const [spark] = await readSparkBuckets(prisma, id, [type], 7, PHONE_FIRST);
    return {
      tile: Number(tile.value),
      card: Number(card.value),
      spark: spark.value,
    };
  }

  it("reads the other source on the tile and the card, as the sparkline does", async () => {
    // The phone lay in a drawer and reported last.
    expect(
      await headlines(
        [
          ["GARMIN", 12, 8_000],
          ["APPLE_HEALTH", 20, 0],
        ],
        "ACTIVITY_STEPS",
      ),
    ).toEqual({ tile: 8_000, card: 8_000, spark: 8_000 });
  });

  it("goes by the source's whole day, not by one reading of 0", async () => {
    // The preferred source counted in the morning: it keeps the day, and the
    // headline is its total, not the evening's reading of 0.
    expect(
      await headlines(
        [
          ["APPLE_HEALTH", 8, 300],
          ["APPLE_HEALTH", 20, 0],
          ["GARMIN", 12, 8_000],
        ],
        "ACTIVITY_STEPS",
      ),
    ).toEqual({ tile: 300, card: 300, spark: 300 });
  });

  it("is from the chart's source where no ladder tells two apart", async () => {
    expect(
      await headlines(
        [
          ["APPLE_HEALTH", 8, 1],
          ["MANUAL", 20, 3],
        ],
        "FALL_COUNT",
      ),
    ).toEqual({ tile: 1, card: 1, spark: 1 });
  });
});

describe("one source, two devices", () => {
  it("gives the Coach and the features the tile's latest and mean", async () => {
    const id = "point-value-two-devices";
    await prisma.user.create({ data: { id, username: id } });
    const now = new Date();
    const day = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - 1,
    );
    // A smart scale in the morning, a hand entry in Health in the evening.
    await prisma.measurement.createMany({
      data: [
        { value: 81.4, deviceType: "scale", hour: 7 },
        { value: 82.9, deviceType: "unknown", hour: 19 },
      ].map(({ value, deviceType, hour }) => ({
        userId: id,
        type: "WEIGHT" as const,
        value,
        unit: "kg",
        source: "APPLE_HEALTH" as const,
        deviceType,
        measuredAt: new Date(day + hour * 3_600_000),
      })),
    });
    const [tile] = await readLatestCanonical(id, null, null, ["WEIGHT"]);
    const means = await readWindowMeans(id);
    const { rows } = await readNewestRowsPerType(id, ["WEIGHT"], {
      perTypeCap: 10,
      ladder: { priorityJson: null, timeZone: "UTC" },
    });
    expect(Number(tile.value)).toBe(82.9);
    expect(rows.at(-1)!.value).toBe(82.9);
    expect(means.WEIGHT.avg30).toBe(82.15);
    expect(rows.reduce((s, r) => s + r.value, 0) / rows.length).toBeCloseTo(
      82.15,
      9,
    );
  });
});

describe("a second scale that joined this month", () => {
  const id = "point-value-second-scale";
  const DAY = 86_400_000;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id,
        username: id,
        timezone: "UTC",
        sourcePriorityJson: PRIORITY,
        dashboardWidgetsJson: {
          version: 1,
          widgets: [],
          comparisonBaseline: "lastMonth",
        },
      },
    });
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const at = (ago: number, hour: number) =>
      new Date(today.getTime() - ago * DAY + hour * 3_600_000);
    const row = (
      type: "WEIGHT" | "PULSE",
      value: number,
      source: "WITHINGS" | "APPLE_HEALTH" | "GARMIN",
      measuredAt: Date,
    ) => ({
      userId: id,
      type,
      value,
      unit: type === "WEIGHT" ? "kg" : "bpm",
      source,
      measuredAt,
    });
    await prisma.measurement.createMany({
      data: Array.from({ length: 58 }, (_, i) => i + 1).flatMap((ago) => [
        row("WEIGHT", 80, "WITHINGS", at(ago, 7)),
        row("PULSE", 60, "APPLE_HEALTH", at(ago, 7)),
        ...(ago <= 25
          ? [
              row("WEIGHT", 84, "APPLE_HEALTH", at(ago, 8)),
              row("PULSE", 70, "GARMIN", at(ago, 8)),
            ]
          : []),
      ]),
    });
  });

  it("moves no average in the comparison block, as on the tile", async () => {
    const means = await readWindowMeans(id);
    const snapshot = await buildComparisonSnapshotForUser(id);
    const metric = (type: string) =>
      snapshot!.metrics.find((m) => m.type === type);
    expect(metric("weight")).toMatchObject({
      currentAvg: 80,
      baselineAvg: 80,
      delta: 0,
      deltaPercent: 0,
    });
    expect(metric("weight")!.currentAvg).toBe(means.WEIGHT.avg30);
    expect(metric("pulse")).toMatchObject({ baselineAvg: 60, delta: 0 });
    expect(metric("pulse")!.currentAvg).toBe(means.PULSE.avg30);
  });

  it("cuts the readings at the window's own instants, not at whole days", async () => {
    const own = "point-value-window-edges";
    await prisma.user.create({
      data: { id: own, username: own, sourcePriorityJson: PRIORITY },
    });
    await prisma.measurement.createMany({
      data: [
        ["2026-05-01T06:00:00Z", 70],
        ["2026-05-01T18:00:00Z", 80],
        ["2026-05-03T06:00:00Z", 82],
        ["2026-05-03T18:00:00Z", 95],
      ].map(([at, value]) => ({
        userId: own,
        type: "WEIGHT" as const,
        value: Number(value),
        unit: "kg",
        source: "WITHINGS" as const,
        measuredAt: new Date(at),
      })),
    });
    const gt = new Date("2026-05-01T12:00:00Z");
    const lte = new Date("2026-05-03T12:00:00Z");
    expect(await canonicalWindowAverage(own, "WEIGHT", { gt, lte })).toBe(81);
  });

  it("leaves the BMI series on the tile's scale", async () => {
    const bmi = await computeBmi(id, {
      ageYears: 40,
      sex: "MALE",
      heightCm: 180,
      timezone: "UTC",
    });
    if (bmi.status !== "ok") throw new Error(bmi.reason);
    expect(bmi.value.bmi).toBe(24.7);
    expect(bmi.value.series).toEqual(Array(30).fill(24.7));
  });
});
