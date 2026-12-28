import { describe, expect, it } from "vitest";

import { molarMass, formulaLabel } from "../atomic-weights";
import { scaleUnitOf, shiftPowerOfTen } from "../scale";

/** The scale step `convertLabValue` takes when both units share a family. */
function convertByScale(value: number, from: string, to: string) {
  const a = scaleUnitOf(from);
  const b = scaleUnitOf(to);
  if (!a || !b || a.family !== b.family) return null;
  return shiftPowerOfTen(value, a.exponent - b.exponent);
}

describe("scale families", () => {
  it("puts each unit in the family of its quantity", () => {
    expect(scaleUnitOf("mg/dL")?.family).toBe("mass");
    expect(scaleUnitOf("pmol/L")?.family).toBe("amount");
    expect(scaleUnitOf("mIU/L")?.family).toBe("activity");
    expect(scaleUnitOf("10³/µL")?.family).toBe("count");
  });

  it("derives the exponent from the prefix and the volume", () => {
    // Relative to g/L.
    expect(scaleUnitOf("g/L")?.exponent).toBe(0);
    expect(scaleUnitOf("g/dL")?.exponent).toBe(1);
    expect(scaleUnitOf("mg/dL")?.exponent).toBe(-2);
    expect(scaleUnitOf("µg/mL")?.exponent).toBe(-3);
    expect(scaleUnitOf("µg/mL")).toEqual(scaleUnitOf("mg/L"));
    expect(scaleUnitOf("ng/mL")?.exponent).toBe(-6);
    expect(scaleUnitOf("ng/dL")?.exponent).toBe(-8);
    expect(scaleUnitOf("pg/mL")?.exponent).toBe(-9);
  });

  it("knows a unit by any spelling the normaliser resolves", () => {
    expect(scaleUnitOf("mg/dl")).toEqual(scaleUnitOf("mg/dL"));
    expect(scaleUnitOf("ug/L")).toEqual(scaleUnitOf("µg/L"));
    expect(scaleUnitOf("umol/l")).toEqual(scaleUnitOf("µmol/L"));
  });

  it("knows no family for a unit that is not a plain scale", () => {
    expect(scaleUnitOf("%")).toBeNull();
    expect(scaleUnitOf("mmol/mol")).toBeNull();
    expect(scaleUnitOf("furlongs")).toBeNull();
    // A lone capital M is mega, not milli: not read as a scale unit at all.
    expect(scaleUnitOf("MIU/L")).toBeNull();
  });

  it("does not make mass to amount a scale pair", () => {
    expect(convertByScale(1, "mg/dL", "mmol/L")).toBeNull();
    expect(convertByScale(1, "g/L", "mol/L")).toBeNull();
  });

  it("keeps the 10^9/L of a blood count apart from g/L", () => {
    expect(scaleUnitOf("G/L")?.family).toBe("count");
    expect(scaleUnitOf("g/L")?.family).toBe("mass");
    expect(convertByScale(1, "G/L", "g/L")).toBeNull();
  });

  it("reads the US spellings of a blood count as the same count (#1421)", () => {
    for (const unit of ["x10E3/uL", "10E3/uL", "K/uL", "10*9/L"]) {
      expect(convertByScale(5.2, unit, "10^9/L")).toBe(5.2);
      expect(convertByScale(5.2, "10^9/L", unit)).toBe(5.2);
    }
    for (const unit of ["x10E6/uL", "10E6/uL", "M/uL", "10*12/L"]) {
      expect(convertByScale(4.6, unit, "10^12/L")).toBe(4.6);
    }
    // Thousands are not millions.
    expect(convertByScale(1, "x10E3/uL", "10^12/L")).toBe(0.001);
  });
});

describe("blood counts printed another way", () => {
  const thousandPerMicrolitre = scaleUnitOf("10^3/µL");
  const millionPerMicrolitre = scaleUnitOf("10^6/µL");

  it("reads a cubic millimetre as a microlitre", () => {
    for (const unit of [
      "10^3/mm³",
      "10^3/mm3",
      "10^3/mm^3",
      "10^3/cumm",
      "10^3/cu mm",
      "10^3 / cmm",
      "x10^3/uL",
      "x10*3/mm3",
    ]) {
      expect(scaleUnitOf(unit), unit).toEqual(thousandPerMicrolitre);
    }
    expect(scaleUnitOf("10^6/mm³")).toEqual(millionPerMicrolitre);
  });

  it("reads a multiplier written as an unambiguous word", () => {
    for (const unit of ["Tsd./µl", "Tsd/ul", "thou/mm3", "Thousand/uL"]) {
      expect(scaleUnitOf(unit), unit).toEqual(thousandPerMicrolitre);
    }
    for (const unit of ["Mio./µl", "Mio/ul", "million/mm³", "Million/uL"]) {
      expect(scaleUnitOf(unit), unit).toEqual(millionPerMicrolitre);
    }
  });

  it("reads 10^3/mL, 10^6/L and Polish cell counts from their prefixes (#2312)", () => {
    const millionPerLitre = scaleUnitOf("10^6/L");
    expect(millionPerLitre).toEqual({ family: "count", exponent: 6 });
    expect(scaleUnitOf("10^3/mL")).toEqual(millionPerLitre);
    expect(scaleUnitOf("tys/ml")).toEqual(millionPerLitre);
    expect(scaleUnitOf("tys./ml")).toEqual(millionPerLitre);

    // 1 mln/ml = 1 tys/µl = 1 x 10^9/L (exponent 9).
    const billionPerLitre = scaleUnitOf("10^9/L");
    expect(billionPerLitre).toEqual({ family: "count", exponent: 9 });
    for (const unit of [
      "10^6/mL",
      "mln/ml",
      "mln./ml",
      "tys/µl",
      "tys./µl",
      "tys/uL",
    ]) {
      expect(scaleUnitOf(unit), unit).toEqual(billionPerLitre);
    }

    for (const unit of ["mln/µl", "mln./µl", "mln/uL"]) {
      expect(scaleUnitOf(unit), unit).toEqual(millionPerMicrolitre);
    }
  });

  it("reads a bare count per volume", () => {
    expect(scaleUnitOf("/nl")).toEqual(scaleUnitOf("10^9/L"));
    expect(scaleUnitOf("/pl")).toEqual(scaleUnitOf("10^12/L"));
    expect(scaleUnitOf("/µl")).toEqual({ family: "count", exponent: 6 });
    expect(scaleUnitOf("/mm³")).toEqual({ family: "count", exponent: 6 });
  });

  it("does not guess at mil, a thousand in one language and a million in another", () => {
    expect(scaleUnitOf("mil/mm^3")).toBeNull();
    expect(scaleUnitOf("mil/uL")).toBeNull();
    expect(scaleUnitOf("mill/cumm")).toBeNull();
  });

  it("leaves a unit that only ends like one of these alone", () => {
    expect(scaleUnitOf("mg/mm3")).toBeNull();
    expect(scaleUnitOf("thousand")).toBeNull();
  });
});

describe("shiftPowerOfTen", () => {
  it("multiplies for a positive power and divides for a negative one", () => {
    expect(shiftPowerOfTen(5, 3)).toBe(5000);
    expect(shiftPowerOfTen(5, -3)).toBe(0.005);
    expect(shiftPowerOfTen(5, 0)).toBe(5);
  });

  it("is exact where multiplying by 10^-n is not", () => {
    // 3 * 1e-3 is 0.003 with a stray last digit; 3 / 1000 is exact.
    expect(shiftPowerOfTen(3, -3)).toBe(0.003);
  });
});

describe("atomic weights", () => {
  it("sums a molar mass from the table, without float noise", () => {
    expect(molarMass({ C: 6, H: 12, O: 6 })).toBe(180.156);
    expect(molarMass({ Ca: 1 })).toBe(40.078);
    expect(molarMass({ N: 2 })).toBe(28.014);
  });

  it("writes a formula in a stable order", () => {
    expect(formulaLabel({ O: 6, H: 12, C: 6 })).toBe("C6H12O6");
    expect(formulaLabel({ Ca: 1 })).toBe("Ca");
    expect(formulaLabel({ C: 1, H: 4, N: 2, O: 1 })).toBe("CH4N2O");
  });
});
