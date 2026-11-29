/**
 * The optional parts of a first setup: which apply where.
 */
import { describe, expect, it } from "vitest";

import {
  CHECKLIST_EXTRA_IDS,
  checklistExtraApplies,
} from "../checklist-extras";

describe("the optional checklist rows", () => {
  it("keeps the guardian's rows in a managed profile and drops the person-only ones", () => {
    const managed = CHECKLIST_EXTRA_IDS.filter((id) =>
      checklistExtraApplies(id, "managed"),
    );
    expect(managed).toEqual(["emergencyCard", "careFeed", "reportSchedule"]);
    expect(
      CHECKLIST_EXTRA_IDS.every((id) => checklistExtraApplies(id, "self")),
    ).toBe(true);
  });
});
