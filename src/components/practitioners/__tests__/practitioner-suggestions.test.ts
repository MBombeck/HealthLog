import { describe, expect, it } from "vitest";

import { withPractice, type Draft } from "../practitioner-sheet";

const EMPTY: Draft = {
  name: "",
  specialty: "",
  practice: "",
  location: "",
  phone: "",
  note: "",
};

const KNOWN = [
  { practice: "Praxis am Park", location: "Parkstraße 1", phone: "0234 1" },
  { practice: "MVZ Nord", location: null, phone: "0234 2" },
];

describe("withPractice", () => {
  it("fills the address and phone of a known practice", () => {
    const next = withPractice(EMPTY, "praxis am park", KNOWN);
    expect(next.practice).toBe("praxis am park");
    expect(next.location).toBe("Parkstraße 1");
    expect(next.phone).toBe("0234 1");
  });

  it("never overwrites what was typed", () => {
    const next = withPractice(
      { ...EMPTY, location: "Hinterhof" },
      "Praxis am Park",
      KNOWN,
    );
    expect(next.location).toBe("Hinterhof");
    expect(next.phone).toBe("0234 1");
  });

  it("leaves the fields alone for an unknown practice or a missing value", () => {
    expect(withPractice(EMPTY, "Praxis am", KNOWN)).toEqual({
      ...EMPTY,
      practice: "Praxis am",
    });
    expect(withPractice(EMPTY, "MVZ Nord", KNOWN).location).toBe("");
  });
});
