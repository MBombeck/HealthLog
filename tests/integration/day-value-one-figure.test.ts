/**
 * One figure for a day, wherever it is shown.
 *
 * Pulse: a watch sends one a minute, so the tile leads with the latest day's
 * value. The app's card and the "Usual range" strip took the newest single
 * reading, and after a run said 151 beside a tile at 70 and a curve of day
 * means.
 *
 * Steps: a day still running is part of a total. Averaged in as a whole day
 * it pulled the tile's, the goal's and the assistant's mean down each morning.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { readWindowMeans } from "@/lib/analytics/window-means";
import { computeSummariesSlice } from "@/lib/analytics/summaries-slice";
import { buildDashboardSummary } from "@/lib/dashboard/summary/build";
import { readActivityFeature } from "@/lib/insights/activity-feature";
import { buildCoachReadStrip } from "@/lib/insights/derived/coach-read";
import { __resetAllCachesForTests } from "@/lib/cache/server-cache";
import { getPrismaClient, truncateAllTables } from "./setup";

const USER = "day-value-one-figure";
const prisma = getPrismaClient();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Midnight UTC of today; the account lives in UTC. */
const today = new Date();
today.setUTCHours(0, 0, 0, 0);
const at = (daysBack: number, hour: number) =>
  new Date(today.getTime() - daysBack * DAY + hour * HOUR);

beforeEach(async () => {
  __resetAllCachesForTests();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER, username: USER, timezone: "UTC" },
  });
});

describe("pulse", () => {
  beforeEach(async () => {
    // Twenty ordinary days up to yesterday, and a run at the end of it.
    const rows = [];
    for (let day = 1; day <= 20; day++) {
      for (let hour = 0; hour < 24; hour++) {
        rows.push({
          userId: USER,
          type: "PULSE" as const,
          value: 64 + ((day + hour) % 3),
          unit: "bpm",
          source: "APPLE_HEALTH" as const,
          measuredAt: at(day, hour),
          externalId: `pulse-${day}-${hour}`,
        });
      }
    }
    rows.push({
      userId: USER,
      type: "PULSE" as const,
      value: 151,
      unit: "bpm",
      source: "APPLE_HEALTH" as const,
      measuredAt: new Date(at(1, 23).getTime() + 30 * 60_000),
      externalId: "pulse-run",
    });
    await prisma.measurement.createMany({ data: rows });
  });

  it("is the day's value on the tile, on the app's card and in the strip", async () => {
    const slice = await computeSummariesSlice(USER);
    const tile = slice.summaries.PULSE.latest!;
    expect(tile).toBeLessThan(80);

    const summary = await buildDashboardSummary(USER, "UTC", {
      greetingName: "Test",
      locale: "en",
    });
    const card = summary.metrics.find((m) => m.kind === "pulse")!;
    expect(card.latestValue).toBeCloseTo(tile, 1);

    const strip = await buildCoachReadStrip(USER, "PULSE", "en", {
      tz: "UTC",
    });
    expect(strip.baseline?.latest).toBeCloseTo(tile, 1);
  });
});

describe("steps", () => {
  it("are averaged over the days that have ended", async () => {
    const total = (daysBack: number, value: number) => ({
      userId: USER,
      type: "ACTIVITY_STEPS" as const,
      value,
      unit: "steps",
      source: "APPLE_HEALTH" as const,
      measuredAt: at(daysBack, 0),
      externalId: `stats:steps-${daysBack}`,
    });
    const rows = Array.from({ length: 20 }, (_, i) => total(i + 1, 8000));
    await prisma.measurement.createMany({ data: [...rows, total(0, 300)] });

    const slice = await computeSummariesSlice(USER);
    expect(slice.summaries.ACTIVITY_STEPS).toMatchObject({
      avg7: 8000,
      avg30: 8000,
    });
    __resetAllCachesForTests();
    expect((await readWindowMeans(USER)).ACTIVITY_STEPS).toEqual({
      avg7: 8000,
      avg30: 8000,
    });
    const stored = await prisma.measurement.findMany({
      where: { userId: USER },
      orderBy: { measuredAt: "asc" },
    });
    const feature = await readActivityFeature(USER, stored, new Date(), null);
    expect(feature).toMatchObject({ avg7: 8000, avg30: 8000 });
  });
});
