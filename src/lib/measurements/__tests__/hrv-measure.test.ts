import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2013 — the HRV rule (`hrv-measure.ts`) as the server reads it, as the
 * assessment registry applies it and as the trends row charts it. A Garmin
 * account with an imported SDNN history used to get an RMSSD chart beside an
 * SDNN assessment, and the trends row charted SDNN alone.
 */

const present = new Set<string>();
const moduleOn = new Map<string, boolean>();

vi.mock("@/lib/measurements/newest-per-type", () => ({
  countLiveReadingsPerType: vi.fn(
    async (_userId: string, types: readonly string[]) =>
      new Map(types.filter((t) => present.has(t)).map((t) => [t, 1])),
  ),
}));
vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: vi.fn(
    async (_userId: string, key: string) => moduleOn.get(key) ?? true,
  ),
}));

import {
  hrvMetricStatusMeta,
  readPrimaryHrvMeasure,
} from "@/lib/measurements/hrv-measure-read";
import {
  getMetricStatusMeta,
  metricIdForMeasurementType,
} from "@/lib/insights/metric-status-registry";
import { selectTrendCharts } from "@/lib/insights/trend-chart-select";
import type { DailyBriefing } from "@/lib/ai/schema";
import type { HrvMeasure } from "@/lib/measurements/hrv-measure";

beforeEach(() => {
  present.clear();
  moduleOn.clear();
});

describe("readPrimaryHrvMeasure", () => {
  it("reads RMSSD when the account has both", async () => {
    present.add("HRV_RMSSD").add("HEART_RATE_VARIABILITY");
    expect(await readPrimaryHrvMeasure("u1")).toBe("HRV_RMSSD");
  });

  it("reads SDNN only without RMSSD", async () => {
    present.add("HEART_RATE_VARIABILITY");
    expect(await readPrimaryHrvMeasure("u1")).toBe("HEART_RATE_VARIABILITY");
  });

  it("reads nothing without either", async () => {
    expect(await readPrimaryHrvMeasure("u1")).toBeNull();
  });

  it("keeps to SDNN with the recovery module off, as the dashboard does", async () => {
    present.add("HRV_RMSSD").add("HEART_RATE_VARIABILITY");
    moduleOn.set("recovery", false);
    expect(await readPrimaryHrvMeasure("u1")).toBe("HEART_RATE_VARIABILITY");
  });

  it("lets RMSSD stand in with recovery off when there is no SDNN", async () => {
    present.add("HRV_RMSSD");
    moduleOn.set("recovery", false);
    expect(await readPrimaryHrvMeasure("u1")).toBe("HRV_RMSSD");
  });
});

describe("the HRV assessment", () => {
  const meta = getMetricStatusMeta("HEART_RATE_VARIABILITY")!;

  it("is read from and named after the account's measure", () => {
    expect(hrvMetricStatusMeta(meta, "HRV_RMSSD")).toMatchObject({
      id: "HEART_RATE_VARIABILITY",
      measurementType: "HRV_RMSSD",
      displayName: "Heart-rate variability (RMSSD)",
    });
    expect(hrvMetricStatusMeta(meta, "HEART_RATE_VARIABILITY")).toMatchObject({
      measurementType: "HEART_RATE_VARIABILITY",
      displayName: "Heart-rate variability (SDNN)",
    });
  });

  it("is refreshed by a new reading of either measure", () => {
    expect(metricIdForMeasurementType("HRV_RMSSD")).toBe(
      "HEART_RATE_VARIABILITY",
    );
    expect(metricIdForMeasurementType("HEART_RATE_VARIABILITY")).toBe(
      "HEART_RATE_VARIABILITY",
    );
  });
});

describe("the trends row HRV slot", () => {
  const hrvBriefing: DailyBriefing = {
    paragraph: "Briefing.",
    keyFindings: [
      {
        tone: "watch",
        headline: "h",
        detail: "d",
        delta: null,
        sourceWindow: "30d",
        sourceMetric: "hrv",
      },
    ],
  };
  // The measure is the server's (`presence.hrvMeasure`); the row reads it.
  const hrvChart = (
    metrics: Record<string, { count: number }>,
    hrvMeasure: HrvMeasure | null,
  ) =>
    selectTrendCharts(hrvBriefing, {
      presence: { metrics, hasMood: false, hrvMeasure },
    }).find((chart) => chart.metric === "hrv");

  it("charts RMSSD, named, when the account has both", () => {
    expect(
      hrvChart(
        { HRV_RMSSD: { count: 3 }, HEART_RATE_VARIABILITY: { count: 3 } },
        "HRV_RMSSD",
      ),
    ).toMatchObject({
      types: ["HRV_RMSSD"],
      titleKey: "measurements.typeHrvRmssd",
    });
  });

  it("charts SDNN, named, without RMSSD", () => {
    expect(
      hrvChart(
        { HEART_RATE_VARIABILITY: { count: 3 } },
        "HEART_RATE_VARIABILITY",
      ),
    ).toMatchObject({
      types: ["HEART_RATE_VARIABILITY"],
      titleKey: "measurements.typeHeartRateVariability",
    });
  });

  it("charts RMSSD for an RMSSD-only account instead of leaving the slot out", () => {
    expect(hrvChart({ HRV_RMSSD: { count: 3 } }, "HRV_RMSSD")?.types).toEqual([
      "HRV_RMSSD",
    ]);
  });

  it("charts the served measure even when the counts would pick the other", () => {
    expect(
      hrvChart(
        { HRV_RMSSD: { count: 3 }, HEART_RATE_VARIABILITY: { count: 3 } },
        "HEART_RATE_VARIABILITY",
      )?.types,
    ).toEqual(["HEART_RATE_VARIABILITY"]);
  });
});
