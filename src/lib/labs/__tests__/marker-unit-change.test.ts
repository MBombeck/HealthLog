import { describe, expect, it } from "vitest";

import { BIOMARKER_CATALOG } from "../biomarker-catalog";
import {
  planMarkerUnitChange,
  readingAfterUnitChange,
  type ChangingReading,
  type MarkerUnitChange,
} from "../marker-unit-change";
import {
  classifyReferenceRange,
  formatReferenceRange,
  readableBound,
} from "../reference-range";
import { shownResultText, unitForStorage } from "../serialise";
import { analyteConversionFor } from "../unit-conversion/registry";

const marker = { id: "m", unit: "mg/dL", lowerBound: 70, upperBound: 99 };

function plan(
  input: Partial<Parameters<typeof planMarkerUnitChange>[0]>,
): MarkerUnitChange {
  const result = planMarkerUnitChange({
    marker,
    units: [],
    to: "mmol/L",
    analyteKey: null,
    ...input,
  });
  if (result.kind !== "ok") throw new Error(result.kind);
  return result.change;
}

const reading = (over: Partial<ChangingReading>): ChangingReading => ({
  value: null,
  unit: "mg/dL",
  referenceLow: null,
  referenceHigh: null,
  sourceReferenceLow: null,
  sourceReferenceHigh: null,
  sourceValue: null,
  sourceUnit: null,
  ...over,
});

/** Typed numbers of every size a report prints. */
const PRINTED = Array.from({ length: 400 }, (_, i) =>
  Number(((i * 7919 + 13) / 10 ** (i % 7)).toPrecision(1 + (i % 7))),
);

function backAgain(forth: MarkerUnitChange, from: string, key: string | null) {
  return plan({
    marker: {
      id: "m",
      unit: forth.to,
      lowerBound: forth.lowerBound,
      upperBound: forth.upperBound,
    },
    units: forth.units,
    to: from,
    analyteKey: key,
  });
}

describe("there and back", () => {
  it("gives the same numbers for a factor the person entered", () => {
    for (const factor of [0.37, 3, 18.0182, 1 / 3, 1000, 0.0555074508, 7e-6]) {
      for (const n of PRINTED) {
        const forth = plan({
          marker: { ...marker, lowerBound: n, upperBound: null },
          units: [{ unit: "strip", factor: 1.7 }],
          factor,
        });
        const stored = reading({
          value: n,
          referenceLow: n,
          sourceReferenceHigh: n,
        });
        const there = readingAfterUnitChange(stored, forth)!;
        expect(there).toMatchObject({ sourceValue: n, sourceUnit: "mg/dL" });
        const back = backAgain(forth, "mg/dL", null);
        expect(readingAfterUnitChange(there, back)).toEqual(stored);
        expect(back.lowerBound).toBe(n);
        expect(back.units[0]).toEqual({ unit: "strip", factor: 1.7 });
      }
    }
  });

  it("gives the same numbers for every pair of units the tables know", () => {
    let pairs = 0;
    for (const { slug } of BIOMARKER_CATALOG) {
      const units = Object.keys(analyteConversionFor(slug)?.units ?? {});
      for (const from of units) {
        for (const to of units) {
          if (from === to) continue;
          pairs += 1;
          for (const n of PRINTED.slice(0, 60)) {
            const forth = plan({
              marker: { id: "m", unit: from, lowerBound: n, upperBound: null },
              to,
              analyteKey: slug,
            });
            const stored = reading({
              value: n,
              unit: from,
              sourceReferenceLow: n,
            });
            const there = readingAfterUnitChange(stored, forth)!;
            const back = backAgain(forth, from, slug);
            expect(readingAfterUnitChange(there, back)).toEqual(stored);
            expect(back.lowerBound).toBe(n);
          }
        }
      }
    }
    expect(pairs).toBeGreaterThan(10);
  });

  it("gives a number with sixteen digits back from what was printed", () => {
    const own = [{ unit: "strip", factor: 1.7 }];
    const stored = reading({
      value: 61.3 * 1.7,
      sourceValue: 61.3,
      sourceUnit: "strip",
    });
    const forth = plan({ units: own, factor: 0.37 });
    const there = readingAfterUnitChange(stored, forth)!;
    expect(there.sourceValue).toBe(61.3);
    expect(
      readingAfterUnitChange(there, backAgain(forth, "mg/dL", null)),
    ).toEqual(stored);
  });
});

describe("the plan", () => {
  it("asks for a factor nothing knows, and uses the marker's own over the tables", () => {
    const ask = (units: { unit: string; factor: number }[]) =>
      planMarkerUnitChange({ marker, units, to: "mmol/L", analyteKey: null });
    expect(ask([])).toEqual({ kind: "factorNeeded" });
    const own = plan({
      units: [{ unit: "mmol/l", factor: 20 }],
      analyteKey: "fasting-glucose",
    });
    expect(own.convert(100)).toBe(5);
    expect(own.units).toEqual([{ unit: "mg/dL", factor: 0.05 }]);
  });

  it("refuses what the marker's other units cannot follow", () => {
    const hba1c = (units: { unit: string; factor: number }[]) =>
      planMarkerUnitChange({
        marker: { ...marker, unit: "%" },
        units,
        to: "mmol/mol",
        analyteKey: "hba1c",
      }).kind;
    expect(hba1c([])).toBe("ok");
    expect(hba1c([{ unit: "pct", factor: 1 }])).toBe("refused");
    const ten = Array.from({ length: 10 }, (_, i) => ({
      unit: `u${i}`,
      factor: 1,
    }));
    expect(
      planMarkerUnitChange({
        marker,
        units: ten,
        to: "x",
        analyteKey: null,
        factor: 2,
      }).kind,
    ).toBe("refused");
  });

  it("leaves a text result and a reading nothing converts alone", () => {
    const change = plan({ factor: 2 });
    expect(readingAfterUnitChange(reading({}), change)).toBeNull();
    expect(
      readingAfterUnitChange(reading({ value: 3, unit: "furlong" }), change),
    ).toBeNull();
  });
});

describe("a bound under another unit than its marker's", () => {
  const mmol = { unit: "mmol/L" };
  it("names the unit it is a number in, and only then", () => {
    const shown = (valueText: string, unit: string) =>
      shownResultText({ valueText, unit }, mmol);
    expect(shown("<0.5", "mg/dL")).toBe("<0.5 mg/dL");
    expect(shown("<0.5", "mmol/l")).toBe("<0.5");
    expect(shown("<0.5", "")).toBe("<0.5");
    expect(shown("<0.5 g/L", "mg/dL")).toBe("<0.5 g/L");
    expect(shown("negative", "mg/dL")).toBe("negative");
  });

  it("is stored in the unit its report states", () => {
    expect(unitForStorage("<0.5", " mg/dL ", mmol)).toBe("mg/dL");
    expect(unitForStorage("<0.5", undefined, mmol)).toBe("mmol/L");
    expect(unitForStorage("negative", "mg/dL", mmol)).toBe("mmol/L");
    expect(unitForStorage(null, "mg/dL", mmol)).toBe("mmol/L");
  });
});

describe("a converted range", () => {
  it("keeps a value on its limit, and shows four digits of a long bound", () => {
    expect(classifyReferenceRange(5.550000000000001, null, 5.55)).toBe(
      "in-range",
    );
    expect(classifyReferenceRange(5.5501, null, 5.55)).toBe("above");
    expect(formatReferenceRange(3.88496076189, 5.49444450611, String)).toBe(
      "3.885–5.494",
    );
    expect(readableBound(12345.678901234)).toBe(12346);
    for (const typed of [0.034, 150000, 3.8849, 1234.5678]) {
      expect(readableBound(typed)).toBe(typed);
    }
  });
});
