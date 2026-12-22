/**
 * GUARD: one rule for how many fraction digits a metric is shown with.
 *
 * The measurement list and the metric pages each kept a list of the types
 * shown as whole numbers, and the lists drifted: active energy read "666 kcal"
 * in the list and "Min 551.0 kcal" on its page, a visceral fat level the other
 * way round. `isWholeNumberMetric` is the one list; the list cell and the
 * stat strips both answer from it, for every measurement type.
 */
import { describe, expect, it } from "vitest";

import { MeasurementType } from "@/generated/prisma/client";
import { rawDisplayFractionDigits } from "@/lib/measurements/display-transform";
import {
  isWholeNumberMetric,
  metricFractionDigits,
} from "@/lib/measurements/value-domain";

const TYPES = Object.values(MeasurementType) as string[];

describe("fraction digits follow one rule", () => {
  it("enumerates the measurement types (an empty sweep proves nothing)", () => {
    expect(TYPES.length).toBeGreaterThan(100);
    expect(TYPES.filter(isWholeNumberMetric).length).toBeGreaterThan(20);
  });

  it("the list cell and the stat strips agree on every whole-number type", () => {
    const disagree = TYPES.filter(
      (type) =>
        (rawDisplayFractionDigits(type) === 0) !==
        (metricFractionDigits(type) === 0),
    );
    expect(disagree).toEqual([]);
  });

  it("names the readings a person reads in whole units", () => {
    for (const type of [
      "ACTIVITY_STEPS",
      "ACTIVE_ENERGY_BURNED",
      "RESTING_HEART_RATE",
      "BLOOD_PRESSURE_SYS",
      "VISCERAL_FAT",
    ]) {
      expect(metricFractionDigits(type)).toBe(0);
    }
    expect(metricFractionDigits("WEIGHT")).toBe(1);
    expect(rawDisplayFractionDigits("WEIGHT")).toBeUndefined();
  });
});
