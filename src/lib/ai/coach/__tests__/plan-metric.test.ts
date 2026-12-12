import { describe, expect, it } from "vitest";

import {
  isHrvPlanMetric,
  planMetricLabel,
  resolvePlanMetric,
} from "../plan-metric";

describe("resolvePlanMetric", () => {
  it("maps the keys the model writes to a series and a label", () => {
    expect(resolvePlanMetric("SLEEP", null)?.type).toBe("SLEEP_DURATION");
    expect(resolvePlanMetric("blood pressure", null)).toMatchObject({
      type: "BLOOD_PRESSURE_SYS",
      labelKey: "measurements.typeBloodPressure",
    });
    expect(resolvePlanMetric("Steps", null)?.type).toBe("ACTIVITY_STEPS");
    expect(resolvePlanMetric("pulse", null)?.type).toBe("RESTING_HEART_RATE");
  });

  it("reads an HRV plan from the account's HRV measure (#2013)", () => {
    // RMSSD whenever the account has it, SDNN only without: the caller
    // passes the measure the rule chose; the plan never picks one itself.
    for (const metric of ["HRV", "heart rate variability"]) {
      expect(resolvePlanMetric(metric, "HRV_RMSSD")).toEqual({
        type: "HRV_RMSSD",
        label: "Heart-rate variability (RMSSD)",
        labelKey: "insights.hrv.title",
      });
      expect(resolvePlanMetric(metric, "HEART_RATE_VARIABILITY")?.type).toBe(
        "HEART_RATE_VARIABILITY",
      );
      expect(resolvePlanMetric(metric, null)).toBeNull();
      expect(isHrvPlanMetric(metric)).toBe(true);
    }
    expect(isHrvPlanMetric("WEIGHT")).toBe(false);
    // A screen names the plan "HRV", not one measure.
    expect(planMetricLabel("HRV", (key) => key)).toBe("insights.hrv.title");
  });

  it("returns null for a metric HealthLog does not read", () => {
    expect(resolvePlanMetric("mood vibes", null)).toBeNull();
  });
});
