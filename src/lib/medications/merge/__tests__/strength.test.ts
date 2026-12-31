import { describe, expect, it } from "vitest";

import { factsDiffer, impliedDose, looksLikeSame } from "../strength";

const med = (name: string, dose = "—", over: object = {}) => ({
  name,
  dose,
  deliveryForm: "ORAL",
  rxNormCode: null as string | null,
  atcCode: null as string | null,
  ...over,
});

describe("looksLikeSame", () => {
  it.each([
    ["Insulin lispro", "Insulin glargine"],
    ["Vitamin B12", "Vitamin D3"],
    ["Amlodipine/Valsartan 5/160", "Amlodipine 5 mg"],
    ["Metoprolol 95 mg", "Metoprolol 47,5 mg"],
    ["Morphine ampoule", "Morphine tablet"],
  ])("does not take %s for %s", (a, b) => {
    expect(looksLikeSame(med(a), med(b))).toBe(false);
  });

  it("takes the whole name, whichever field the strength is in", () => {
    expect(looksLikeSame(med("Ramipril 5 mg"), med("ramipril", "5 mg"))).toBe(
      true,
    );
    expect(looksLikeSame(med("Ramipril"), med("Ramipril", "5 mg"))).toBe(true);
  });

  it("takes a shared code, and nothing against another one", () => {
    const a = med("Altace", "5 mg", { rxNormCode: "1" });
    expect(looksLikeSame(a, med("Ramipril", "5 mg", { rxNormCode: "1" }))).toBe(
      true,
    );
    expect(looksLikeSame(a, med("Altace", "5 mg", { rxNormCode: "2" }))).toBe(
      false,
    );
    expect(looksLikeSame(a, med("Altace", "10 mg", { rxNormCode: "1" }))).toBe(
      false,
    );
  });
});

describe("factsDiffer", () => {
  it("compares strengths across units, and forms", () => {
    expect(factsDiffer(med("A", "0,5 g"), med("A", "500 mg"))).toBe(false);
    expect(factsDiffer(med("A", "50 µg"), med("A", "0.05 mg"))).toBe(false);
    expect(factsDiffer(med("A", "5 mg"), med("A", "10 mg"))).toBe(true);
    expect(factsDiffer(med("A", "5 mg"), med("A", "1 pieces"))).toBe(false);
    expect(
      factsDiffer(med("A"), med("A", "—", { deliveryForm: "INJECTION" })),
    ).toBe(true);
  });
});

describe("impliedDose", () => {
  it("is the dose of the Apple Health medication where the other says another", () => {
    expect(impliedDose(med("A", "5 mg"), med("A", "10 mg"))).toBe("5 mg");
    expect(impliedDose(med("A 95 mg"), med("A", "47,5 mg"))).toBe("95 mg");
    expect(impliedDose(med("A", "0.5 g"), med("A", "500 mg"))).toBeNull();
    expect(impliedDose(med("A"), med("A", "10 mg"))).toBeNull();
  });
});
