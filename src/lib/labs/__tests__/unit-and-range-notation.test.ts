/**
 * One notation per report line: the range beside a value is read with the
 * decimal mark the value is read with, and a unit is the same unit however its
 * power of ten or its micro sign is printed.
 */
import { describe, expect, it } from "vitest";

import { convertLabValue } from "../unit-conversion/convert";
import { labUnitDisplay } from "../dimensionless";
import { readLabValues } from "../lab-text-parser";
import { parseReferenceRange } from "../parse-reference-range";
import { sameLabUnit } from "../unit-normalise";

const bounds = (
  text: string,
  unit: string | null = null,
  decimal: "dot" | "comma" | null = null,
) => {
  const range = parseReferenceRange(text, unit, decimal);
  return [range?.low, range?.high];
};

describe("a range read with its document's decimal mark", () => {
  it("reads three decimals in the document's own mark", () => {
    expect(bounds("3.000 - 20.000", "ng/mL", "dot")).toEqual([3, 20]);
    expect(bounds("3,000 - 20,000", "ng/mL", "comma")).toEqual([3, 20]);
    expect(bounds("0.450-4.500", "uIU/mL", "dot")).toEqual([0.45, 4.5]);
  });

  it("reads the other mark as the thousands it is", () => {
    expect(bounds("150.000 - 400.000", "/µl", "comma")).toEqual([
      150_000, 400_000,
    ]);
    expect(bounds("1.000,0 - 2.500,0", null, "comma")).toEqual([1000, 2500]);
  });

  it("keeps only the text when the other mark could be either", () => {
    expect(bounds("0.450 - 4.500", null, "comma")).toEqual([null, null]);
    expect(bounds("3.500 - 5.100", "mmol/L", "comma")).toEqual([null, null]);
  });

  it("keeps the rule for a string on its own", () => {
    expect(bounds("150.000 - 400.000")).toEqual([150_000, 400_000]);
    expect(bounds("1.234 - 2.345")).toEqual([null, null]);
    expect(bounds("0.450 - 0.950")).toEqual([0.45, 0.95]);
  });

  it("gives value and range of one line the same scale", () => {
    const { rows } = readLabValues(
      [
        "Hemoglobin 14.1 g/dL 12.0 - 16.0",
        "Folate 2.900 ng/mL 3.000 - 20.000",
      ].join("\n"),
      { ocr: false },
    );
    expect(rows.find((row) => row.label === "Folate")).toMatchObject({
      value: 2.9,
      referenceLow: 3,
      referenceHigh: 20,
    });
  });
});

describe("a unit in another spelling", () => {
  it("reads raised digits and a caret as one unit", () => {
    for (const unit of ["10^3/µL", "10^9/L", "x10^6/µL", "10^-3/L"]) {
      expect(sameLabUnit(unit, labUnitDisplay(unit)), unit).toBe(true);
    }
    expect(sameLabUnit("10³/µL", "10⁶/µL")).toBe(false);
  });

  it("still converts a count printed with raised digits", () => {
    const converted = convertLabValue({
      analyteKey: null,
      value: 6.2,
      from: "10⁹/L",
      to: "10^3/µL",
    });
    expect(converted).toMatchObject({ ok: true, value: 6.2 });
  });

  it("keeps a range whose unit differs only in spelling", () => {
    expect(bounds("30 - 400 ug/l", "µg/L")).toEqual([30, 400]);
    expect(bounds("30 - 400 μg/l", "µg/L")).toEqual([30, 400]);
    expect(bounds("10 - 50 u/l", "U/L")).toEqual([10, 50]);
    expect(bounds("30 - 400 mg/L", "µg/L")).toEqual([null, null]);
  });
});
