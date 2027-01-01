import { describe, expect, it } from "vitest";

import { comparableReadings } from "../comparable";

const r = (value: number | null, unit: string, unitMissing = false) => ({
  value,
  unit,
  unitMissing,
});

describe("comparableReadings", () => {
  it("keeps the numbers in the unit, however it is spelled", () => {
    const rows = [r(95, "mg/dL"), r(5.2, "mmol/L"), r(null, "mg/dL")];
    expect(comparableReadings(rows, "mg/dl")).toEqual([rows[0]]);
    expect(comparableReadings(rows)).toEqual([rows[0], rows[1]]);
  });

  it("never takes two numbers of unknown units for the same unit", () => {
    const rows = [r(104, "", true), r(5.2, "", true)];
    expect(comparableReadings(rows, "")).toEqual([]);
    expect(comparableReadings(rows)).toEqual([]);
  });

  it("compares the numbers of a marker that has no unit", () => {
    const rows = [r(3.1, ""), r(3.4, "")];
    expect(comparableReadings(rows, "")).toEqual(rows);
  });
});
