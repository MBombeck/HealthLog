/**
 * An emptied optional field of a custom metric is cleared: the update takes
 * `null` for it and leaves a missing key as stored, so the create's body with
 * the empty fields left out kept the old target range while the form said the
 * metric was updated.
 */
import { describe, expect, it } from "vitest";

import { metricFields, metricSaveBody } from "../custom-metric-form";
import type { CustomMetricDto } from "../types";
import {
  createCustomMetricSchema,
  updateCustomMetricSchema,
} from "@/lib/validations/custom-metrics";

const FULL = {
  name: "Grip",
  unit: "kg",
  targetLow: 30,
  targetHigh: 50,
  decimals: 1,
  description: "Left hand",
  correlationEnabled: false,
} as CustomMetricDto;
const EMPTY = { low: "", high: "", decimals: "", description: " " };

describe("what saving a custom metric sends", () => {
  const seed = metricFields(FULL, "de");

  it("clears every nullable field that was emptied", () => {
    const body = metricSaveBody(seed, { ...seed, ...EMPTY }, true, "de");
    expect(body).toEqual({
      targetLow: null,
      targetHigh: null,
      decimals: null,
      description: null,
    });
    expect(updateCustomMetricSchema.safeParse(body).success).toBe(true);
    const nullable = Object.entries(updateCustomMetricSchema.shape)
      .filter(([, field]) => field.safeParse(null).success)
      .map(([key]) => key);
    expect(Object.keys(body).sort()).toEqual(nullable.sort());
  });

  it("sends only what changed", () => {
    expect(metricSaveBody(seed, { ...seed, high: "55,5" }, true, "de")).toEqual(
      {
        targetHigh: 55.5,
      },
    );
  });

  it("keeps a bound with three decimals that nobody touched", () => {
    const opened = metricFields({ ...FULL, targetLow: 1.234 }, "de");
    expect(opened.low).toBe("1,234");
    expect(
      metricSaveBody(opened, { ...opened, description: "Right" }, true, "de"),
    ).toEqual({ description: "Right" });
  });

  it("leaves empty fields out of a new metric", () => {
    const body = metricSaveBody(seed, { ...seed, ...EMPTY }, false, "de");
    expect(body).toEqual({
      name: "Grip",
      unit: "kg",
      correlationEnabled: false,
    });
    expect(createCustomMetricSchema.safeParse(body).success).toBe(true);
  });
});
