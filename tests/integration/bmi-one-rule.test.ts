/**
 * One BMI for the Coach and an assistant over MCP: the weight over the height
 * in the profile, as on the BMI page. The value a scale stored with a height
 * of its own answers only while the profile has none (#1976).
 *
 * The record holds a weight of 81 kg a day beside a scale's BMI of 26.4. At
 * 180 cm the BMI is 25.0, so either number names the series it was read from.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { UNBOUNDED_REACH } from "@/lib/ai/coach/history-reach";
import { __resetCoachSnapshotCacheForTests } from "@/lib/ai/coach/snapshot";
import { readDayForTool } from "@/lib/ai/coach/tools/day-read";
import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import { buildMcpDataInventory } from "@/lib/mcp/data-inventory";
import { compareMetric, getMetricBaseline } from "@/lib/mcp/rich-reads";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { userDayKey } from "@/lib/tz/format";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const DAY = 86_400_000;
const TZ = "Europe/Berlin";

async function seed(args: {
  heightCm: number | null;
  scaleBmi?: boolean;
  dateOfBirth?: Date;
}): Promise<string> {
  const { id: userId } = await getPrismaClient().user.create({
    data: {
      username: "bmi-one-rule",
      email: "bmi-one-rule@example.test",
      timezone: TZ,
      heightCm: args.heightCm,
      dateOfBirth: args.dateOfBirth ?? new Date("1986-05-01T00:00:00Z"),
      createdAt: new Date(Date.now() - 400 * DAY),
    },
  });
  const rows = Array.from({ length: 25 }, (_, i) => {
    const measuredAt = new Date(Date.now() - (i + 1) * DAY);
    return [
      { type: "WEIGHT" as const, value: 81, unit: "kg" },
      ...(args.scaleBmi === false
        ? []
        : [{ type: "BODY_MASS_INDEX" as const, value: 26.4, unit: "kg/m²" }]),
      { type: "RESTING_HEART_RATE" as const, value: 52, unit: "bpm" },
    ].map((row) => ({
      ...row,
      userId,
      source: "WITHINGS" as const,
      measuredAt,
    }));
  });
  await getPrismaClient().measurement.createMany({ data: rows.flat() });
  await recomputeUserRollups(userId);
  return userId;
}

const coach = (userId: string, name: string, args: Record<string, unknown>) =>
  executeCoachTool({
    userId,
    name,
    rawArguments: JSON.stringify(args),
    reach: UNBOUNDED_REACH,
  });

/** Every BMI the Coach and the MCP reads state for a record, by reader. */
async function statedBmi(userId: string): Promise<Record<string, unknown>> {
  const compared = await compareMetric(userId, {
    metric: "bmi",
    metricB: "weight",
    window: "last30days",
  });
  const baseline = await getMetricBaseline(userId, { metric: "bmi" });
  const inventory = await buildMcpDataInventory(userId);
  return {
    compare: compared.a?.mean?.toFixed(1),
    baseline: baseline.latest?.toFixed(1),
    series: JSON.stringify(
      await coach(userId, "get_metric_series", {
        metric: "bmi",
        window: "last30days",
      }),
    ),
    table: JSON.stringify(
      await coach(userId, "get_metric_table", {
        metric: "bmi",
        window: "last30days",
        granularity: "day",
      }),
    ),
    allTime: JSON.stringify(
      await coach(userId, "get_metric_table", {
        metric: "bmi",
        window: "allTime",
      }),
    ),
    days: inventory.entries.find((entry) => entry.metric === "bmi")?.count,
  };
}

describe("the Coach and MCP state one BMI", () => {
  beforeEach(async () => {
    await truncateAllTables(getPrismaClient());
    __resetCoachSnapshotCacheForTests();
  });

  it("computes it from the weight where the profile has a height", async () => {
    const stated = await statedBmi(await seed({ heightCm: 180 }));
    expect(stated).toMatchObject({
      compare: "25.0",
      baseline: "25.0",
      days: 25,
    });
    for (const reader of ["series", "table", "allTime"]) {
      expect(stated[reader], reader).toMatch(/\b25\b/);
      expect(stated[reader], reader).not.toContain("26.4");
      expect(stated[reader], reader).not.toMatch(/\b81\b/);
    }
  });

  it("does so for an account whose scale never sent one", async () => {
    const stated = await statedBmi(
      await seed({ heightCm: 180, scaleBmi: false }),
    );
    expect(stated).toMatchObject({ compare: "25.0", days: 25 });
    expect(stated.table).toMatch(/\b25\b/);
  });

  it("reads the scale's value without a height in the profile", async () => {
    const stated = await statedBmi(await seed({ heightCm: null }));
    expect(stated).toMatchObject({
      compare: "26.4",
      baseline: "26.4",
      days: 25,
    });
    for (const reader of ["series", "table", "allTime"]) {
      expect(stated[reader], reader).toContain("26.4");
    }
  });

  it("names an older history in BMI, not in kilograms", async () => {
    const userId = await seed({ heightCm: 180 });
    await getPrismaClient().$executeRaw`
      UPDATE measurements SET measured_at = measured_at - INTERVAL '100 days'
      WHERE user_id = ${userId}`;
    const miss = JSON.stringify(
      await coach(userId, "get_metric_series", {
        metric: "bmi",
        window: "last30days",
      }),
    );
    expect(miss).toContain("BODY_MASS_INDEX");
    expect(miss).toMatch(/"mean":25\b/);
    expect(miss).not.toMatch(/WEIGHT|"unit":"kg"|26\.4/);
  });

  it("keeps the scale's row out of a day a model reads", async () => {
    const day = userDayKey(new Date(Date.now() - 3 * DAY), TZ);
    const typesOf = async (userId: string) => {
      const read = await readDayForTool({
        userId,
        date: day,
        reach: UNBOUNDED_REACH,
      });
      return read.present ? read.data.values.map((v) => v.type) : [];
    };
    const withHeight = await typesOf(await seed({ heightCm: 180 }));
    expect(withHeight).toContain("WEIGHT");
    expect(withHeight).not.toContain("BODY_MASS_INDEX");
    await truncateAllTables(getPrismaClient());
    expect(await typesOf(await seed({ heightCm: null }))).toContain(
      "BODY_MASS_INDEX",
    );
  });
});

describe("the resting-pulse band an assistant reads", () => {
  beforeEach(() => truncateAllTables(getPrismaClient()));

  it("is 60 to 100 for an adult, with the unremarkable stretch named", async () => {
    const userId = await seed({ heightCm: 180 });
    const read = await getMetricBaseline(userId, { metric: "resting_hr" });
    expect(read.referenceBand).toEqual({
      low: 60,
      high: 100,
      unremarkableLow: 40,
    });
  });

  it("is the row of the age for a child", async () => {
    const userId = await seed({
      heightCm: 140,
      dateOfBirth: new Date(Date.now() - 10.5 * 365 * DAY),
    });
    const read = await getMetricBaseline(userId, { metric: "resting_hr" });
    expect(read.referenceBand).toEqual({ low: 70, high: 110 });
  });
});
