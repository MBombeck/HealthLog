import { describe, expect, it } from "vitest";

import { practitionerBody, type Draft } from "../practitioner-sheet";

/**
 * #1116 — a vaccination centre has no one named on the door. The entry saves
 * with the practice alone instead of asking for the same name twice, and an
 * entry naming neither stays unsaveable.
 */
const EMPTY: Draft = {
  name: "",
  specialty: "",
  practice: "",
  location: "",
  phone: "",
  note: "",
};

describe("practitionerBody", () => {
  it("saves a practice alone under its own name, without repeating it", () => {
    expect(
      practitionerBody({ ...EMPTY, practice: "  City Vaccination Centre " }),
    ).toMatchObject({ name: "City Vaccination Centre", practice: null });
  });

  it("keeps a person's name and their practice apart", () => {
    expect(
      practitionerBody({ ...EMPTY, name: "Dr. Example", practice: "Clinic" }),
    ).toMatchObject({ name: "Dr. Example", practice: "Clinic" });
  });

  it("refuses an entry that names neither", () => {
    expect(practitionerBody({ ...EMPTY, name: " ", phone: "123" })).toBeNull();
  });
});
