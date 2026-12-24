/**
 * The HRV day chart draws one measure, the one with more samples that day
 * (`dayChartHrvMeasure`), and names it. A watch's SDNN samples beside a
 * single nightly RMSSD value draw the day as SDNN, even for an account whose
 * HRV is RMSSD; they are never mixed. The SQL fold is pinned in
 * `tests/integration/garmin-intraday.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  type: string;
  value: number;
  source: string;
  measuredAt: Date;
  externalId: string | null;
}

const fixture = vi.hoisted(() => ({
  rows: [] as Row[],
  primary: "HRV_RMSSD" as string | null,
}));

function matching(where: Record<string, unknown>): Row[] {
  return fixture.rows.filter(
    (r) =>
      r.type === where.type &&
      (where.source === undefined || r.source === where.source),
  );
}

vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: {
      groupBy: async ({ where }: { where: Record<string, unknown> }) =>
        [...new Set(matching(where).map((r) => r.source))].map((source) => ({
          source,
        })),
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        matching(where).filter((r) => r.externalId?.startsWith("stats:")),
    },
  },
}));
vi.mock("@/lib/measurements/dense-bucket-read", async () => {
  const { makeFakeDenseBucketRead } =
    await import("@/lib/measurements/__tests__/fake-dense-bucket-read");
  return makeFakeDenseBucketRead(({ where }) => matching(where));
});
vi.mock("@/lib/measurements/hrv-measure-read", () => ({
  readPrimaryHrvMeasure: async () => fixture.primary,
}));

import { loadIntradayVital } from "@/lib/analytics/intraday-vital-io";
import { dayChartHrvMeasure } from "@/lib/measurements/hrv-measure";
import type { MeasurementType } from "@/generated/prisma/client";

const DAY = "2026-12-15";
const BOTH = new Set<MeasurementType>(["HRV_RMSSD", "HEART_RATE_VARIABILITY"]);

const reading = (type: string, source: string, hhmm: string): Row => ({
  type,
  value: type === "HRV_RMSSD" ? 38 : 52,
  source,
  measuredAt: new Date(`${DAY}T${hhmm}:00Z`),
  externalId: `${type}-${hhmm}`,
});

const load = () => loadIntradayVital("u1", "UTC", DAY, "hrv", BOTH, null);

describe("HRV day chart measure", () => {
  beforeEach(() => {
    fixture.primary = "HRV_RMSSD";
    fixture.rows = [
      reading("HRV_RMSSD", "GARMIN", "03:00"),
      ...["01:05", "02:15", "04:25", "05:35", "06:45"].map((t) =>
        reading("HEART_RATE_VARIABILITY", "APPLE_HEALTH", t),
      ),
    ];
  });

  it("draws the SDNN samples beside one RMSSD value, named as SDNN", async () => {
    const day = await load();
    expect(day).toMatchObject({
      type: "HEART_RATE_VARIABILITY",
      source: "APPLE_HEALTH",
      unit: "ms",
    });
    expect(day.series.reduce((n, b) => n + b.count, 0)).toBe(5);
    // Never a mix: no RMSSD value in the series.
    expect(day.series.every((b) => b.mean === 52)).toBe(true);
  });

  it("draws RMSSD when it has more samples", async () => {
    fixture.rows = [
      ...["00:05", "00:15", "00:25"].map((t) =>
        reading("HRV_RMSSD", "GARMIN", t),
      ),
      reading("HEART_RATE_VARIABILITY", "APPLE_HEALTH", "09:05"),
    ];
    expect((await load()).type).toBe("HRV_RMSSD");
  });

  it("answers an empty day with no sample of either", async () => {
    fixture.rows = [];
    expect(await load()).toMatchObject({ type: null, series: [] });
  });

  it("breaks a tie for the account's measure, then RMSSD", () => {
    const tie = () => 3;
    expect(dayChartHrvMeasure(tie, "HEART_RATE_VARIABILITY")).toBe(
      "HEART_RATE_VARIABILITY",
    );
    expect(dayChartHrvMeasure(tie, "HRV_RMSSD")).toBe("HRV_RMSSD");
    expect(dayChartHrvMeasure(tie, null)).toBe("HRV_RMSSD");
    expect(dayChartHrvMeasure(() => 0, "HRV_RMSSD")).toBeNull();
  });
});
