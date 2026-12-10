/**
 * Summed day totals from two EXTERNAL access tokens (#1940), against Postgres.
 *
 * Two bridges sending the same steps through two tokens are two writers of
 * one total. Every reader keeps one token per hour (the larger total in the
 * hour, then the smaller token id) and the rollup tier folds the same pick,
 * so a double-reported day reads once on the rollup path and on every live
 * path, while a handover day (one bridge until noon, the other from noon)
 * keeps both halves. A row without a token is kept as before, and one bridge
 * sending the same batch twice still reads once.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { POST as batchMeasurements } from "@/app/api/measurements/batch/route";
import {
  buildSourceRankCase,
  canonicalMeasurementsFrom,
} from "@/lib/analytics/source-rank-sql";
import { readActivityDays } from "@/lib/analytics/score/activity-read";
import { readLocalDailyStats } from "@/lib/day/daily-stats";
import { readCanonicalCumulativeDayTotals } from "@/lib/measurements/cumulative-day-totals";
import { readHourCells } from "@/lib/measurements/dense-bucket-read";
import { readDayAggregates } from "@/lib/measurements/day-aggregates";
import { readLiveBuckets } from "@/lib/measurements/daily-series-read";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { readCanonicalRollupBuckets } from "@/lib/rollups/measurement-read";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";

import { callRoute } from "../kit/call-route";
import { makeToken, makeUser, type BearerFixture } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

const DAY = "2026-11-10";
const DAY_START = new Date(`${DAY}T00:00:00.000Z`);
const WINDOW_FROM = new Date("2026-11-01T00:00:00.000Z");
const WINDOW_TO = new Date("2026-11-30T00:00:00.000Z");

let userId: string;
let first: BearerFixture;
let second: BearerFixture;

beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "UTC" });
  userId = user.id;
  first = await makeToken(user, {
    permissions: [MEASUREMENTS_WRITE_SCOPE],
    name: "Bridge A",
  });
  second = await makeToken(user, {
    permissions: [MEASUREMENTS_WRITE_SCOPE],
    name: "Bridge B",
  });
});

/**
 * Step samples of one bridge inside the given hours, ids prefixed per bridge.
 * Each bridge samples at its own minute (`at`), as two apps do: two rows of
 * one source at the same instant are one reading, not two writers.
 */
async function sendSteps(
  auth: BearerFixture,
  prefix: string,
  samples: Array<{ hour: number; value: number }>,
  at = prefix === "b" ? "30" : "00",
) {
  const res = await callRoute(batchMeasurements, {
    method: "POST",
    route: "/api/measurements/batch",
    body: {
      entries: samples.map(({ hour, value }) => {
        const hh = String(hour).padStart(2, "0");
        return {
          hkIdentifier: "HKQuantityTypeIdentifierStepCount",
          value,
          unit: "count",
          startDate: `${DAY}T${hh}:${at}:00.000Z`,
          endDate: `${DAY}T${hh}:${at}:00.000Z`,
          externalId: `${prefix}-${hh}`,
        };
      }),
    },
    auth,
  });
  expect(res.status).toBeLessThan(300);
}

/** One bridge's whole-day total, the overwriting `stats:` row. */
async function sendDayTotal(auth: BearerFixture, value: number) {
  const res = await callRoute(batchMeasurements, {
    method: "POST",
    route: "/api/measurements/batch",
    body: {
      entries: [
        {
          hkIdentifier: "HKQuantityTypeIdentifierStepCount",
          value,
          unit: "count",
          startDate: `${DAY}T12:00:00.000Z`,
          endDate: `${DAY}T12:00:00.000Z`,
          externalId: `stats:HKQuantityTypeIdentifierStepCount:${DAY}`,
        },
      ],
    },
    auth,
  });
  expect(res.status).toBeLessThan(300);
}

/** The day's value on every reader that cuts it, rollup and live. */
async function dayTotals(): Promise<Record<string, number>> {
  await recomputeUserRollups(userId, { from: WINDOW_FROM, to: WINDOW_TO });

  const rollupDay = await readCanonicalRollupBuckets({
    userId,
    type: "ACTIVITY_STEPS",
    granularity: "DAY",
    from: DAY_START,
    to: new Date(DAY_START.getTime() + 86_400_000),
    userPriorityJson: null,
  });
  const rollupMonth = await readCanonicalRollupBuckets({
    userId,
    type: "ACTIVITY_STEPS",
    granularity: "MONTH",
    from: WINDOW_FROM,
    to: WINDOW_TO,
    userPriorityJson: null,
  });

  const rank = buildSourceRankCase(null, '"type"', '"source"');
  const [canonical] = await prisma.$queryRawUnsafe<Array<{ total: number }>>(
    `SELECT SUM(m."value")::double precision AS total
       FROM ${canonicalMeasurementsFrom(rank, undefined, "ACTIVITY_STEPS")}
      WHERE date_trunc('day', m."measured_at") = $2`,
    userId,
    DAY_START,
  );

  const aggregates = await readDayAggregates({
    userId,
    type: "ACTIVITY_STEPS",
    since: WINDOW_FROM,
    timeZone: "UTC",
    sourcePriority: null,
  });

  const live = await readLiveBuckets({
    userId,
    type: "ACTIVITY_STEPS",
    from: WINDOW_FROM,
    to: WINDOW_TO,
    cap: 100,
    priorityJson: null,
    grain: "daily",
    timeZone: "UTC",
  });

  const local = await readLocalDailyStats({
    userId,
    types: ["ACTIVITY_STEPS"],
    from: WINDOW_FROM,
    to: WINDOW_TO,
    tz: "UTC",
    priorityJson: null,
  });

  const dayTotals = await readCanonicalCumulativeDayTotals({
    userId,
    type: "ACTIVITY_STEPS",
    timeZone: "UTC",
    fromDateKey: DAY,
    toDateKey: DAY,
    priorityJson: null,
  });

  const cells = await readHourCells({
    userId,
    type: "ACTIVITY_STEPS",
    since: WINDOW_FROM,
    timeZone: "UTC",
    summed: true,
    bySource: true,
  });

  const activity = await readActivityDays({
    db: prisma,
    userId,
    priority: null,
    timezone: "UTC",
    asOf: new Date(`${DAY}T23:00:00.000Z`),
    workouts: false,
  });

  return {
    cumulativeDayTotals: dayTotals[0]?.total ?? NaN,
    hourCells: cells.reduce((t, c) => t + c.value, 0),
    activityPillar: activity.days.find((d) => d.day === DAY)?.value ?? NaN,
    rollupDay: rollupDay[0]?.sumValue ?? NaN,
    rollupMonth: rollupMonth[0]?.sumValue ?? NaN,
    canonicalCte: Number(canonical?.total),
    dayAggregates: aggregates.find((d) => d.day === DAY)?.sum ?? NaN,
    liveDaily: live[0]?.value ?? NaN,
    localDaily: local.get("ACTIVITY_STEPS")?.get(DAY) ?? NaN,
  };
}

function expectEvery(totals: Record<string, number>, expected: number) {
  for (const [reader, value] of Object.entries(totals)) {
    expect({ reader, value }).toEqual({ reader, value: expected });
  }
}

describe("summed day totals from two EXTERNAL tokens", () => {
  it("reads a double-reported day once, hour by hour, on the rollup and every live path", async () => {
    await sendSteps(first, "a", [
      { hour: 8, value: 3000 },
      { hour: 12, value: 3000 },
      { hour: 18, value: 2000 },
    ]);
    await sendSteps(second, "b", [
      { hour: 8, value: 2900 },
      { hour: 12, value: 3100 },
      { hour: 18, value: 1500 },
    ]);

    const tokens = await prisma.measurement.groupBy({
      by: ["ingestTokenId"],
      where: { userId, type: "ACTIVITY_STEPS", deletedAt: null },
      _sum: { value: true },
    });
    expect(tokens).toHaveLength(2);

    // Each hour keeps its larger token: 3000 + 3100 + 2000, not 15500.
    expectEvery(await dayTotals(), 8100);
  });

  it("adds up a handover day: one bridge until noon, the other from noon", async () => {
    await sendSteps(
      first,
      "a",
      [6, 7, 8, 9, 10, 11].map((hour) => ({ hour, value: 500 })),
    );
    await sendSteps(
      second,
      "b",
      [12, 13, 14, 15, 16, 17].map((hour) => ({ hour, value: 600 })),
    );
    expectEvery(await dayTotals(), 3000 + 3600);
  });

  it("keeps the larger token only in the hours both cover", async () => {
    // A 08-11, B 10-13: A alone 08-09, B wins 10-11, B alone 12-13.
    await sendSteps(
      first,
      "a",
      [8, 9, 10, 11].map((hour) => ({ hour, value: 300 })),
    );
    await sendSteps(
      second,
      "b",
      [10, 11, 12, 13].map((hour) => ({ hour, value: 400 })),
    );
    expectEvery(await dayTotals(), 2 * 300 + 4 * 400);
  });

  it("lets a day total compete with the day, never add it to another bridge's hours", async () => {
    await sendDayTotal(first, 10_000);
    await sendSteps(
      second,
      "b",
      Array.from({ length: 24 }, (_, hour) => ({ hour, value: 400 })),
    );
    const stored = await prisma.measurement.count({
      where: { userId, type: "ACTIVITY_STEPS", deletedAt: null },
    });
    expect(stored).toBe(25);
    // 10 000 against 24 x 400 = 9 600: the day total wins, not 19 600.
    expectEvery(await dayTotals(), 10_000);
  });

  it("keeps the hourly bridge when it carries more than the day total", async () => {
    await sendDayTotal(first, 9_000);
    await sendSteps(
      second,
      "b",
      Array.from({ length: 24 }, (_, hour) => ({ hour, value: 400 })),
    );
    expectEvery(await dayTotals(), 9_600);
  });

  it("stays idempotent when one bridge sends the same batch twice", async () => {
    const samples = [
      { hour: 8, value: 3000 },
      { hour: 12, value: 2500 },
    ];
    await sendSteps(first, "a", samples);
    await sendSteps(first, "a", samples);
    expectEvery(await dayTotals(), 5500);
  });

  it("keeps rows without a token as before, beside the kept bridge", async () => {
    await sendSteps(first, "a", [{ hour: 8, value: 3000 }]);
    await sendSteps(second, "b", [{ hour: 8, value: 1000 }]);
    // A reading from before tokens were stored on the row.
    await prisma.measurement.create({
      data: {
        userId,
        type: "ACTIVITY_STEPS",
        value: 500,
        unit: "count",
        source: "EXTERNAL",
        measuredAt: new Date(`${DAY}T20:00:00.000Z`),
        externalId: "legacy-20",
      },
    });
    expectEvery(await dayTotals(), 3500);
  });
});

describe("migration 0670", () => {
  it("marks the EXTERNAL day rows of a two-token day for the full fold, and nothing else", async () => {
    await sendSteps(first, "a", [{ hour: 8, value: 3000 }]);
    await sendSteps(second, "b", [{ hour: 8, value: 1000 }]);
    // A day only one bridge wrote.
    await prisma.measurement.create({
      data: {
        userId,
        type: "ACTIVITY_STEPS",
        value: 700,
        unit: "count",
        source: "EXTERNAL",
        measuredAt: new Date("2026-11-11T08:00:00.000Z"),
        externalId: "single-11",
        ingestTokenId: first.tokenId,
      },
    });
    await recomputeUserRollups(userId, { from: WINDOW_FROM, to: WINDOW_TO });

    const sql = readFileSync(
      join(
        process.cwd(),
        "prisma/migrations/0670_external_day_totals_one_token/migration.sql",
      ),
      "utf8",
    );
    // The DO block alone: the file's `SET LOCAL` needs the migrate runner's
    // transaction.
    await prisma.$executeRawUnsafe(sql.slice(sql.indexOf("DO $migration$")));

    const rows = await prisma.measurementRollup.findMany({
      where: { userId, type: "ACTIVITY_STEPS", granularity: "DAY" },
      select: { bucketStart: true, readingMinValue: true },
      orderBy: { bucketStart: "asc" },
    });
    expect(
      rows.map((r) => [r.bucketStart.toISOString(), r.readingMinValue]),
    ).toEqual([
      [DAY_START.toISOString(), null],
      ["2026-11-11T00:00:00.000Z", 700],
    ]);

    // The fold the boot discovery starts fills the marked row again.
    await recomputeUserRollups(userId, { from: WINDOW_FROM, to: WINDOW_TO });
    const refolded = await prisma.measurementRollup.findFirstOrThrow({
      where: {
        userId,
        type: "ACTIVITY_STEPS",
        granularity: "DAY",
        bucketStart: DAY_START,
      },
      select: { readingMinValue: true, sumValue: true },
    });
    expect(refolded).toEqual({ readingMinValue: 3000, sumValue: 3000 });
  });
});
