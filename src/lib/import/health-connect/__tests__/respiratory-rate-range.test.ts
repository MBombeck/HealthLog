/**
 * Respiratory rate from Health Connect, in the unit it arrives in and against
 * the band it has to pass.
 *
 * `RespiratoryRateRecord.rate` is breaths per minute, a double, and Health
 * Connect admits 0-1000. Wearables write per-minute samples, not resting
 * averages, so a night holds minutes well outside 12-20: an apnoea minute
 * reads 1 or 2, a hard interval 60 and more. The band used to stop at 3 and
 * 60 and refused those, which a full import showed as a run of "not usable"
 * respiratory-rate records with nothing to say which type they were.
 */
import { describe, expect, it } from "vitest";

import { INSTANT_SPECS } from "@/lib/import/health-connect/mapper";
import { classifyRangeRejection } from "@/lib/measurements/plausibility-gate";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";

const spec = INSTANT_SPECS.find(
  (s) => s.table === "respiratory_rate_record_table",
)!;

/** The value one record with this `rate` lands as, or null when refused. */
function landed(rate: number): number | null {
  const rows = spec.map({ rate });
  expect(rows).toHaveLength(1);
  const { type, value } = rows[0]!;
  expect(type).toBe("RESPIRATORY_RATE");
  return classifyRangeRejection(type, value) === null ? value : null;
}

describe("Health Connect respiratory rate", () => {
  it("is read as breaths per minute, unscaled", () => {
    expect(spec.columns).toEqual(["rate"]);
    expect(spec.map({ rate: 14.5 })).toEqual([
      { type: "RESPIRATORY_RATE", value: 14.5 },
    ]);
  });

  it.each([
    ["an apnoea minute", 1],
    ["a minute with two breaths", 2.4],
    ["a slow sleeper", 4],
    ["an opioid-depressed sleeper", 5.8],
    ["deep sleep", 8],
    ["a quiet night", 12.4],
    ["light sleep", 17.25],
    ["awake in bed", 25],
    ["a run", 42],
    ["a hard interval", 64],
    ["a distressed newborn", 95],
    ["the ceiling", 120],
  ])("keeps %s (%f/min)", (_label, rate) => {
    expect(landed(rate)).toBe(rate);
  });

  it.each([
    ["no estimate", 0, "below_min"],
    ["half a breath", 0.5, "below_min"],
    ["a negative sentinel", -1, "below_min"],
    ["just over the ceiling", 120.5, "above_max"],
    ["a per-hour figure", 840, "above_max"],
    ["Health Connect's own maximum", 1000, "above_max"],
  ] as const)("refuses %s (%f)", (_label, rate, direction) => {
    expect(landed(rate)).toBeNull();
    expect(classifyRangeRejection("RESPIRATORY_RATE", rate)).toEqual({
      type: "RESPIRATORY_RATE",
      direction,
    });
  });

  it("refuses a value that is not a number at all", () => {
    expect(spec.map({ rate: Number.NaN })).toEqual([]);
    expect(spec.map({ rate: "14" })).toEqual([]);
    expect(classifyRangeRejection("RESPIRATORY_RATE", Number.NaN)).toEqual({
      type: "RESPIRATORY_RATE",
      direction: "not_finite",
    });
  });

  it("is the band hand entry and every other source check too", () => {
    expect(validateMeasurementRange("RESPIRATORY_RATE", 64)).toBeNull();
    expect(validateMeasurementRange("RESPIRATORY_RATE", 1)).toBeNull();
    expect(validateMeasurementRange("RESPIRATORY_RATE", 0)).not.toBeNull();
    expect(validateMeasurementRange("RESPIRATORY_RATE", 121)).not.toBeNull();
  });
});
