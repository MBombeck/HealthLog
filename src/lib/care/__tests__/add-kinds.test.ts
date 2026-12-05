import { describe, expect, it } from "vitest";

import { CARE_ADD_VIEW, careAddKinds } from "../add-kinds";

const ALL = { manageReminders: true, writeVisits: true };

describe("careAddKinds", () => {
  it("offers one kind on the checkups and procedure views, two on visits", () => {
    expect(careAddKinds("vorsorge", ALL)).toEqual(["reminder"]);
    expect(careAddKinds("visits", ALL)).toEqual(["visit", "series"]);
    expect(careAddKinds("procedures", ALL)).toEqual(["procedure"]);
  });

  it("keeps the button on the body-site view, where it adds a procedure", () => {
    expect(careAddKinds("body-sites", ALL)).toEqual(["procedure"]);
    expect(CARE_ADD_VIEW.procedure).toBe("procedures");
  });

  it("asks the two capabilities separately", () => {
    // A WRITE delegate on the profile section adds visits and no reminder.
    const writer = { manageReminders: false, writeVisits: true };
    expect(careAddKinds("vorsorge", writer)).toEqual([]);
    expect(careAddKinds("visits", writer)).toEqual(["visit", "series"]);
    // A reader adds nothing anywhere.
    const reader = { manageReminders: false, writeVisits: false };
    for (const view of ["vorsorge", "visits", "procedures", "body-sites"]) {
      expect(careAddKinds(view, reader)).toEqual([]);
    }
  });
});
