import { describe, expect, it } from "vitest";

import { reconvertedReading } from "../marker-unit-reconvert";

const stored = {
  value: 4.6,
  unit: "10^3/µL",
  sourceValue: 4.6,
  sourceUnit: "mil/mm3",
  sourceReferenceLow: 4.3,
  sourceReferenceHigh: 5.9,
};

describe("reconvertedReading (#1785)", () => {
  it("writes a reading converted with a wrong factor again from what it printed", () => {
    expect(
      reconvertedReading(stored, "10^3/µL", [
        { unit: "mil/mm3", factor: 1000 },
      ]),
    ).toEqual({
      value: 4600,
      sourceReferenceLow: 4300,
      sourceReferenceHigh: 5900,
    });
  });

  it("leaves a reading that already has the factor's value", () => {
    expect(
      reconvertedReading(
        { ...stored, value: 4600, sourceReferenceLow: 4300 },
        "10^3/µL",
        [{ unit: "mil/mm3", factor: 1000 }],
      ),
    ).toBeNull();
  });

  it("converts a reading stored as printed and keeps the printed figure", () => {
    expect(
      reconvertedReading(
        {
          value: 5,
          unit: "/pL",
          sourceValue: null,
          sourceUnit: null,
          sourceReferenceLow: 4,
          sourceReferenceHigh: null,
        },
        "10^3/µL",
        [{ unit: "/pL", factor: 1000 }],
      ),
    ).toEqual({
      value: 5000,
      unit: "10^3/µL",
      sourceValue: 5,
      sourceUnit: "/pL",
      sourceReferenceLow: 4000,
      sourceReferenceHigh: null,
    });
  });

  it("leaves readings in the marker's unit and units without a factor", () => {
    const own = {
      ...stored,
      sourceValue: null,
      sourceUnit: null,
      value: 4800,
    };
    expect(
      reconvertedReading(own, "10^3/µL", [{ unit: "mil/mm3", factor: 1000 }]),
    ).toBeNull();
    expect(reconvertedReading(stored, "10^3/µL", [])).toBeNull();
    expect(
      reconvertedReading({ ...stored, value: null }, "10^3/µL", [
        { unit: "mil/mm3", factor: 1000 },
      ]),
    ).toBeNull();
  });
});
