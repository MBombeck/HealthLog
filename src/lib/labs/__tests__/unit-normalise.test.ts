import { describe, expect, it } from "vitest";

import {
  normaliseLabUnit,
  sameLabUnit,
  withoutLabUnitAnnotation,
} from "../unit-normalise";

describe("sameLabUnit — spellings of one unit", () => {
  it.each([
    ["mmol/L", "mmol/l"],
    ["mg/dL", "mg/dl"],
    ["mg/dL", "mg/DL"],
    ["mg/dL", " mg / dL "],
    ["mg/dL", "mg/ dL"],
    ["µg/L", "ug/L"],
    ["µg/L", "μg/L"],
    ["µg/L", "mcg/L"],
    ["µmol/L", "umol/l"],
    ["µIU/mL", "uIU/mL"],
    ["x10^3/µL", "x10^3/uL"],
    ["x10^3/µL", "x10^3/µl"],
    ["mg/dL", "MG/DL"],
    ["mmol/L", "MMOL/L"],
    ["µmol/L", "UMOL/L"],
    ["ng/mL", "NG/ML"],
    ["IU/L", "IU/l"],
    ["IU/L", "IU/L"],
    ["mL/min/1.73m²", "mL/min/1.73"],
    ["mL/min/1.73m²", "mL/min/1.73 m2"],
    ["mL/min/1.73m²", "mL/min/1.73m2"],
    ["mL/min/1.73m²", "mL/min/{1.73_m2}"],
    ["mL/min/1.73m²", "mL/min/1.73.m2"],
    // #1421: a power of ten with an asterisk, and the litre before a qualifier.
    ["10^9/L", "10*9/L"],
    ["10^12/L", "10*12/l"],
    ["x10^3/µL", "x10*3/uL"],
    ["ng/mL (FEU)", "ng/ml (FEU)"],
    ["mg/L (FEU)", "mg/l (FEU)"],
    // #2312: trailing footnote asterisks, fl/fL, sek/sec/s, superscript powers.
    ["fL", "fl"],
    ["fL", "fl*"],
    ["fL", "fl**"],
    ["g/dL", "g/dl*"],
    ["pg", "pg*"],
    ["10^9/L", "10*9/L*"],
    ["s", "sek"],
    ["s", "sec"],
    ["s", "sek."],
    ["s", "sec."],
    ["s", "Sek."],
    ["s", "sek.*"],
    ["sek", "sec"],
    ["10^6/µL", "10⁶/µL"],
    ["10^9/L", "10⁹/L"],
    ["10^12/L", "10¹²/L"],
    ["10^3/µL", "10³/µL"],
    ["10^9/L", "10⁹/l"],
    ["10^6/µL", "10⁶/uL"],
  ])("%s = %s", (a, b) => {
    expect(sameLabUnit(a, b)).toBe(true);
    expect(sameLabUnit(b, a)).toBe(true);
  });
});

describe("sameLabUnit — never merges units of different magnitude or kind", () => {
  it.each([
    // The point of the module: nothing that changes the number.
    ["mg/dL", "mmol/L"],
    ["mg/dL", "mg/L"],
    ["mg/L", "µg/L"],
    ["g/dL", "g/L"],
    ["ng/mL", "ng/dL"],
    ["µg/L", "mg/L"],
    ["%", "mmol/mol"],
    ["mmol/L", "µmol/L"],
    ["mmol/L", "mol/L"],
    // Case that carries meaning stays significant.
    ["mIU/L", "MIU/L"],
    ["g/L", "G/L"],
    ["mg", "Mg"],
    ["s", "S"],
    ["u/L", "U/L"],
    ["mmol/L", "Mmol/L"],
    ["pmol/L", "Pmol/L"],
    // Whole-unit matches do not leak into compound units or stray dots/stars.
    ["fl/s", "fL/s"],
    ["sek/L", "s/L"],
    ["s", "s."],
    ["*", ""],
    // A unit the module does not know compares exactly, so it cannot be guessed.
    ["mg/dL", "mg/dl."],
    ["mg/dL", "mg per dL"],
    ["mg/dL", ""],
    // The asterisk fold reads only a leading power of ten, and the qualifier
    // stays part of the unit.
    ["10^9/L", "10*3/L"],
    ["ng/mL (FEU)", "ng/mL (DDU)"],
    ["ng/mL (FEU)", "ng/mL"],
    ["mIU/L", "mIU*/L"],
    ["mL/min/1.73m²", "mL/min"],
    ["mL/min/1.73m²", "mL/min/1.72"],
    ["mL/min/1.73m²", "ML/min/1.73"],
    ["mL/min/1.73m²", "mL/min/1.73 (other)"],
  ])("%s ≠ %s", (a, b) => {
    expect(sameLabUnit(a, b)).toBe(false);
    expect(sameLabUnit(b, a)).toBe(false);
  });

  it("does not turn a unit printed in capitals into one that is not on the list", () => {
    // `G/L` shouted is the blood-count unit, not grams per litre.
    expect(normaliseLabUnit("G/L")).toBe("G/L");
    expect(normaliseLabUnit("MIU/L")).toBe("MIU/L");
  });

  it("keeps enzyme units apart from the micro prefix", () => {
    expect(normaliseLabUnit("u/L")).toBe("u/L");
    expect(normaliseLabUnit("U/L")).toBe("U/L");
  });
});

describe("normaliseLabUnit", () => {
  it("is idempotent", () => {
    for (const unit of [
      "ug/l",
      "MG/DL",
      "mmol/l",
      " x10^3 / uL ",
      "mIU/L",
      "G/L",
      "fl*",
      "g/dl*",
      "pg*",
      "sek.",
      "sec.",
      "10⁶/µL",
      "10⁹/L",
      "10¹²/L",
    ]) {
      const once = normaliseLabUnit(unit);
      expect(normaliseLabUnit(once)).toBe(once);
    }
  });

  it("names the canonical spelling", () => {
    expect(normaliseLabUnit("mmol/l")).toBe("mmol/L");
    expect(normaliseLabUnit("ug/l")).toBe("µg/L");
    expect(normaliseLabUnit("MG/DL")).toBe("mg/dL");
    expect(normaliseLabUnit("fl*")).toBe("fL");
    expect(normaliseLabUnit("g/dl*")).toBe("g/dL");
    expect(normaliseLabUnit("pg*")).toBe("pg");
    expect(normaliseLabUnit("sek.")).toBe("s");
    expect(normaliseLabUnit("10⁹/L")).toBe("10^9/L");
    expect(normaliseLabUnit("10¹²/L")).toBe("10^12/L");
  });

  it("leaves trailing footnote asterisks on the printed unit", () => {
    expect(withoutLabUnitAnnotation("fl*")).toBe("fl*");
    expect(withoutLabUnitAnnotation("g/dl*")).toBe("g/dl*");
    expect(withoutLabUnitAnnotation("pg*")).toBe("pg*");
  });
});

describe("a calculated-value note in the unit", () => {
  it("is not part of the unit", () => {
    expect(sameLabUnit("g/dL (calc)", "g/dL")).toBe(true);
    expect(sameLabUnit("mmol/l (berechnet)", "mmol/L")).toBe(true);
    expect(sameLabUnit("mg/dL (Calc.)", "MG/DL")).toBe(true);
    expect(withoutLabUnitAnnotation("(calc)")).toBe("");
    expect(withoutLabUnitAnnotation(" g/dL (calculated) ")).toBe("g/dL");
  });

  it("keeps any other bracket, so it still surfaces as a mismatch", () => {
    expect(sameLabUnit("mg/dL (fasting)", "mg/dL")).toBe(false);
    expect(withoutLabUnitAnnotation("U/L (37 °C)")).toBe("U/L (37 °C)");
    expect(withoutLabUnitAnnotation("(calc) g/dL")).toBe("(calc) g/dL");
  });
});

describe("a text far too long to be a unit", () => {
  it.each([
    ["tabs", "\t"],
    ["asterisks", "*"],
    ["spaces before slashes", " "],
    ["opening notes", " (calc"],
  ])("is compared as written, without delay: %s", (_, fill) => {
    const long = `a${fill.repeat(250_000 / fill.length)}b`;
    const started = performance.now();
    expect(normaliseLabUnit(long)).toBe(long);
    expect(withoutLabUnitAnnotation(` ${long} `)).toBe(long);
    expect(sameLabUnit(long, "mg/dL")).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
