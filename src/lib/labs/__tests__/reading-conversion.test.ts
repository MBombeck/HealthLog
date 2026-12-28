import { describe, expect, it, vi } from "vitest";

import { readingInMarkerUnit, type ReadingMarker } from "../reading-conversion";

/**
 * A client whose `updateMany` records what the fill wrote; `labResult`, when
 * given, answers how many numbers the marker holds.
 */
function client(
  current: string | null = null,
  labResult?: { count: () => Promise<number>; updateMany: () => unknown },
  biomarkerUpdate = vi.fn(async () => ({ count: 1 })),
  units: Array<{ unit: string; factor: number }> = [],
) {
  return {
    biomarker: {
      updateMany: biomarkerUpdate,
      findUnique: vi.fn(async () => ({ analyteKey: current })),
    },
    biomarkerUnit: { findMany: vi.fn(async () => units) },
    labResult,
  } as never;
}

const glucose: ReadingMarker = {
  id: "bm-1",
  name: "Glucose",
  unit: "mg/dL",
  analyteKey: "fasting-glucose",
};

const read = (
  marker: ReadingMarker,
  value: number,
  unit: string | undefined,
  low: number | null = null,
  high: number | null = null,
  c = client(),
) =>
  readingInMarkerUnit(c, {
    marker,
    value,
    unit,
    sourceReferenceLow: low,
    sourceReferenceHigh: high,
  });

describe("a reading in the marker's own unit", () => {
  it("writes eGFR's truncated printed unit without changing the value or range", async () => {
    const egfr: ReadingMarker = {
      id: "bm-egfr",
      name: "eGFR",
      unit: "mL/min/1.73m²",
      analyteKey: null,
    };
    expect(await read(egfr, 100, "mL/min/1.73", 60, null)).toEqual({
      ok: true,
      converted: false,
      value: 100,
      sourceReferenceLow: 60,
      sourceReferenceHigh: null,
    });
  });

  it.each([
    ["MCV", "fL", "fl*", 89, 80, 96],
    ["aPTT", "s", "sek.", 31, 26, 36],
    ["WBC", "10^9/L", "10⁹/L", 6.1, 4, 10],
    ["RBC", "10^6/µL", "10⁶/µL", 4.7, 4.2, 5.4],
    ["RBC", "10^12/L", "10¹²/L", 4.7, 4.2, 5.4],
  ])(
    "accepts %s in %s when printed as %s without converting (#2312)",
    async (name, markerUnit, printedUnit, value, low, high) => {
      const marker: ReadingMarker = {
        id: "bm-spelling",
        name,
        unit: markerUnit,
        analyteKey: null,
      };
      expect(await read(marker, value, printedUnit, low, high)).toEqual({
        ok: true,
        converted: false,
        value,
        sourceReferenceLow: low,
        sourceReferenceHigh: high,
      });
    },
  );

  it("is stored as stated, with its window untouched", async () => {
    expect(await read(glucose, 95, "mg/dL", 70, 100)).toEqual({
      ok: true,
      converted: false,
      value: 95,
      sourceReferenceLow: 70,
      sourceReferenceHigh: 100,
    });
  });

  it("is the same when the unit is spelled another way or not sent", async () => {
    expect(await read(glucose, 95, " mg/DL ")).toMatchObject({
      ok: true,
      converted: false,
      value: 95,
    });
    expect(await read(glucose, 95, undefined)).toMatchObject({
      ok: true,
      converted: false,
      value: 95,
    });
  });

  it("does not touch the database", async () => {
    const c = client();
    await read({ ...glucose, analyteKey: null }, 95, "mg/dL", null, null, c);
    expect(
      (c as never as { biomarker: { updateMany: unknown } }).biomarker
        .updateMany,
    ).not.toHaveBeenCalled();
  });
});

describe("a reading in another unit", () => {
  it.each([
    ["IU/L", "U/L"],
    ["U/L", "IU/L"],
  ])(
    "writes %s into %s at 1:1 with the printed range",
    async (unit, target) => {
      const alt: ReadingMarker = {
        id: "bm-enzyme",
        name: "ALT",
        unit: target,
        analyteKey: null,
      };
      expect(await read(alt, 25, unit, 10, 40)).toEqual({
        ok: true,
        converted: true,
        value: 25,
        sourceReferenceLow: 10,
        sourceReferenceHigh: 40,
        sourceValue: 25,
        sourceUnit: unit,
      });
    },
  );

  it("is converted into the marker's unit, keeping what the report printed", async () => {
    const result = await read(glucose, 5.6, "mmol/L");
    expect(result).toMatchObject({
      ok: true,
      converted: true,
      sourceValue: 5.6,
      sourceUnit: "mmol/L",
    });
    if (!result.ok) return;
    expect(result.value).toBeCloseTo(5.6 * 18.0182, 9);
  });

  it("stores full precision and trims the printed unit", async () => {
    const result = await read(glucose, 5.6, "  mmol/L ");
    if (!result.ok || !result.converted) throw new Error("not converted");
    expect(result.sourceUnit).toBe("mmol/L");
    expect(result.value).not.toBe(Math.round(result.value));
  });

  it("moves the report's own window with the value", async () => {
    const result = await read(glucose, 5.6, "mmol/L", 3.9, 5.6);
    if (!result.ok) throw new Error("refused");
    expect(result.sourceReferenceLow).toBeCloseTo(3.9 * 18.0182, 9);
    expect(result.sourceReferenceHigh).toBeCloseTo(5.6 * 18.0182, 9);
    expect(result.sourceReferenceLow!).toBeLessThan(
      result.sourceReferenceHigh!,
    );
  });

  it("leaves an open bound open", async () => {
    const result = await read(glucose, 5, "mmol/L", null, 5.6);
    if (!result.ok) throw new Error("refused");
    expect(result.sourceReferenceLow).toBeNull();
    expect(result.sourceReferenceHigh).toBeCloseTo(5.6 * 18.0182, 9);
  });

  it("converts an affine pair: 47.5 mmol/mol is 6.5 % HbA1c", async () => {
    const hba1c: ReadingMarker = {
      id: "bm-2",
      name: "HbA1c",
      unit: "%",
      analyteKey: "hba1c",
    };
    const result = await read(hba1c, 47.5, "mmol/mol", 20, 42);
    if (!result.ok) throw new Error("refused");
    expect(result.value).toBeCloseTo(6.5, 1);
    expect(result.sourceReferenceLow!).toBeLessThan(
      result.sourceReferenceHigh!,
    );
  });

  it("converts by scale alone, for a marker with no analyte", async () => {
    const unknown: ReadingMarker = {
      id: "bm-3",
      name: "Some marker",
      unit: "mg/dL",
      analyteKey: null,
    };
    const result = await read(unknown, 1, "g/L");
    expect(result).toMatchObject({ ok: true, converted: true, value: 100 });
  });

  it.each([
    ["CRP", "mg/L", "µg/mL", 3.2, 0, 5, 3.2, 0, 5],
    ["CRP", "µg/mL", "mg/L", 3.2, 0, 5, 3.2, 0, 5],
    ["WBC", "10^6/L", "10^3/mL", 6100, 4000, 10000, 6100, 4000, 10000],
    ["WBC", "10^9/L", "mln/ml", 6.1, 4, 10, 6.1, 4, 10],
    ["WBC", "10^9/L", "tys./µl", 6.1, 4, 10, 6.1, 4, 10],
    ["WBC", "tys/µl", "tys/ml", 6100, 4000, 10000, 6.1, 4, 10],
  ])(
    "converts %s into %s from %s with its reference range and keeps sourceUnit (#2312)",
    async (
      name,
      targetUnit,
      printedUnit,
      value,
      low,
      high,
      expectedValue,
      expectedLow,
      expectedHigh,
    ) => {
      const marker: ReadingMarker = {
        id: "bm-scale",
        name,
        unit: targetUnit,
        analyteKey: null,
      };
      const result = await read(marker, value, printedUnit, low, high);
      expect(result).toEqual({
        ok: true,
        converted: true,
        value: expectedValue,
        sourceReferenceLow: expectedLow,
        sourceReferenceHigh: expectedHigh,
        sourceValue: value,
        sourceUnit: printedUnit,
      });
    },
  );
});

describe("the analyte is filled on first use", () => {
  it("links a marker that had no key yet, then converts", async () => {
    const c = client();
    const result = await read(
      { id: "bm-1", name: "Blutzucker", unit: "mg/dL", analyteKey: null },
      5.6,
      "mmol/L",
      null,
      null,
      c,
    );
    expect(result).toMatchObject({ ok: true, converted: true });
    const updateMany = (
      c as never as {
        biomarker: { updateMany: ReturnType<typeof vi.fn> };
      }
    ).biomarker.updateMany;
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "bm-1", analyteKey: null },
      data: { analyteKey: "fasting-glucose" },
    });
  });
});

describe("a refusal", () => {
  it("is returned for a marker with no analyte and a different kind of unit", async () => {
    const free: ReadingMarker = {
      id: "bm-4",
      name: "My own marker",
      unit: "mg/dL",
      analyteKey: null,
    };
    expect(await read(free, 5.6, "mmol/L")).toEqual({
      ok: false,
      reason: "unknown_analyte",
    });
  });

  it("is returned for a pair the analyte's entry does not reach", async () => {
    expect(await read(glucose, 5.6, "%")).toEqual({
      ok: false,
      reason: "unknown_unit",
    });
  });

  it("is returned for a value that is not finite", async () => {
    expect(await read(glucose, Number.NaN, "mmol/L")).toEqual({
      ok: false,
      reason: "not_finite",
    });
  });
});

describe("a marker without a unit", () => {
  const unitless = (): ReadingMarker => ({
    id: "bm-2",
    name: "Haemoglobin",
    unit: "",
  });
  const held = (numbers: number) => ({
    count: vi.fn(async () => numbers),
    updateMany: vi.fn(async () => ({ count: 0 })),
  });

  it("takes the unit of its first number while it holds none", async () => {
    const labResult = held(0);
    const adopt = vi.fn(async () => ({ count: 1 }));
    const marker = unitless();
    expect(
      await read(
        marker,
        140,
        "g/L",
        null,
        null,
        client(null, labResult, adopt),
      ),
    ).toEqual({
      ok: true,
      converted: false,
      value: 140,
      sourceReferenceLow: null,
      sourceReferenceHigh: null,
    });
    expect(marker.unit).toBe("g/L");
    expect(adopt).toHaveBeenCalledTimes(1);
  });

  it("refuses a number when it already holds numbers, and stamps no unit on them", async () => {
    const labResult = held(1);
    const adopt = vi.fn(async () => ({ count: 1 }));
    const marker = unitless();
    expect(
      await read(
        marker,
        140,
        "g/L",
        null,
        null,
        client(null, labResult, adopt),
      ),
    ).toEqual({ ok: false, reason: "marker_unit_unset" });
    expect(marker.unit).toBe("");
    expect(adopt).not.toHaveBeenCalled();
    expect(labResult.updateMany).not.toHaveBeenCalled();
  });
});

describe("a unit the person added to the marker (#1785)", () => {
  const rbc: ReadingMarker = {
    id: "bm-rbc",
    name: "Erythrocytes",
    unit: "10^3/µL",
    analyteKey: null,
  };
  const withUnits = (units: Array<{ unit: string; factor: number }>) =>
    client(null, undefined, undefined, units);

  it("is refused without one: no table knows what mil means", async () => {
    expect(await read(rbc, 4.6, "mil/mm3", null, null, withUnits([]))).toEqual({
      ok: false,
      reason: "unknown_unit",
    });
  });

  it("converts by the factor the person set, keeping what the report printed", async () => {
    expect(
      await read(
        rbc,
        4.6,
        " mil/mm3 ",
        4.3,
        5.9,
        withUnits([{ unit: "mil/mm3", factor: 1000 }]),
      ),
    ).toEqual({
      ok: true,
      converted: true,
      value: 4600,
      sourceReferenceLow: 4300,
      sourceReferenceHigh: 5900,
      sourceValue: 4.6,
      sourceUnit: "mil/mm3",
    });
  });

  it("matches the unit spelled another way", async () => {
    expect(
      await read(
        rbc,
        2,
        "mil / mm3",
        null,
        null,
        withUnits([{ unit: "mil/mm3", factor: 1000 }]),
      ),
    ).toMatchObject({ ok: true, value: 2000 });
  });

  it("wins over the tables: the person read the report", async () => {
    // Scale alone would move 1 10^6/µL to 1000 10^3/µL; the person said 1.
    expect(
      await read(
        rbc,
        5,
        "10^6/µL",
        null,
        null,
        withUnits([{ unit: "10^6/µL", factor: 1 }]),
      ),
    ).toMatchObject({ ok: true, converted: true, value: 5, sourceValue: 5 });
  });
});
