import { describe, expect, it } from "vitest";

import {
  adminAuditDetails,
  adminAuditTargetWhere,
} from "../admin-audit-details";

const shown = (action: string, details: unknown) => {
  const out = adminAuditDetails(action, JSON.stringify(details));
  return out === null ? null : (JSON.parse(out) as unknown);
};

describe("adminAuditDetails", () => {
  it("keeps which lab row and which fields changed, never the values", () => {
    expect(
      shown("labResult.update", {
        labResultId: "l1",
        fields: ["analyte", "value"],
        previous: { analyte: "HIV-1 RNA", value: 120 },
      }),
    ).toEqual({ labResultId: "l1", fields: ["analyte", "value"] });
  });

  it("drops the label and the domain facts of a deleted row", () => {
    expect(
      shown("allergy.delete", {
        destroyedModel: "Allergy",
        destroyedId: "a1",
        destroyedLabel: "Penicillin",
        destroyedAt: "2026-01-01T00:00:00.000Z",
        severity: "SEVERE",
      }),
    ).toEqual({ destroyedModel: "Allergy", destroyedId: "a1" });
  });

  it("drops medication names and doses, a family the viewer lists", () => {
    expect(
      shown("medication.create", { medicationId: "m1", name: "Sertraline" }),
    ).toEqual({ medicationId: "m1" });
    expect(shown("medication.glp1.update", { doseValue: 5 })).toBeNull();
  });

  it("does not name the fields of a cycle day", () => {
    expect(
      shown("cycle.day-log.update", {
        dayLogId: "d1",
        fields: ["sexualActivity"],
      }),
    ).toEqual({ dayLogId: "d1" });
  });

  it("shows how many rows an action touched, never how many seizures", () => {
    expect(shown("measurement.delete.bulk", { count: 4 })).toEqual({
      count: 4,
    });
    expect(
      shown("seizures.event.create", {
        eventId: "e1",
        count: 4,
        rescueDoses: 1,
      }),
    ).toEqual({ eventId: "e1" });
    expect(shown("seizures.settings.update", { clusterCount: 3 })).toBeNull();
  });

  it("closes an action and a key nobody has named", () => {
    expect(shown("somethingNew.create", { finding: "x" })).toBeNull();
    expect(adminAuditDetails("labResult.update", "free text")).toBeNull();
  });

  it("shows sign-in and administration rows whole", () => {
    const details = { identifier: "tester", reason: "bad_password" };
    expect(shown("auth.login.failed", details)).toEqual(details);
    expect(shown("admin.user.update", { role: "ADMIN" })).toEqual({
      role: "ADMIN",
    });
  });
});

describe("adminAuditTargetWhere", () => {
  it("matches outside the administrative rows on a whole id only", () => {
    const { OR } = adminAuditTargetWhere("100%");
    expect(OR[0]).toMatchObject({ details: { contains: "100\\%" } });
    expect(OR[0].OR).toContainEqual({ action: { startsWith: "auth." } });
    expect(OR[0].OR).not.toContainEqual({
      action: { startsWith: "medication." },
    });
    expect(OR.slice(1)).toEqual([
      { details: { contains: 'Id":"100\\%"' } },
      { details: { contains: '"id":"100\\%"' } },
    ]);
  });
});
