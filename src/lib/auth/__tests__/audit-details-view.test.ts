import { describe, expect, it } from "vitest";

import {
  auditSubjectId,
  auditTargetWhere,
  presentAuditDetails,
} from "../audit-details-view";

const show = (
  action: string,
  details: object,
  names: [string, string][] = [],
) =>
  JSON.parse(
    presentAuditDetails(action, JSON.stringify(details), new Map(names))!,
  );

describe("the admin's view of an audit row about a record", () => {
  it("keeps ids, field names, instants and counts, and withholds what the record said", () => {
    expect(
      show("labResult.update", {
        labResultId: "lab_1",
        fields: ["value"],
        previous: { value: 7.9, analyte: "HbA1c" },
        destroyedModel: "Allergy",
        destroyedId: "al_1",
        destroyedLabel: "Penicillin",
        destroyedAt: "2026-03-01T08:00:00.000Z",
        readingCount: 4,
        severityBand: "severe",
        mood: "SCHLECHT",
      }),
    ).toEqual({
      labResultId: "lab_1",
      fields: ["value"],
      destroyedModel: "Allergy",
      destroyedId: "al_1",
      destroyedLabel: "[withheld]",
      destroyedAt: "2026-03-01T08:00:00.000Z",
      readingCount: 4,
      severityBand: "[withheld]",
      mood: "[withheld]",
    });
  });

  it.each([
    ["medication.create", { name: "Examplin", autoMarkTaken: true }],
    ["medication.intake.purge", { name: "Examplin" }],
    ["medication.api_endpoint.disable", { medicationName: "Examplin" }],
    ["medication.glp1.update", { doseValue: 0.5, doseUnit: "mg" }],
    ["illness.day-log.upsert", { previousSymptoms: ["fever", "cough"] }],
    ["cycle.profile.goal-nudged", { from: "GENERAL", to: "AVOID_PREGNANCY" }],
    ["user.diabetes.update", { next: true }],
    ["seizures.event.create", { count: 3 }],
    ["seizures.settings.update", { clusterCount: 3 }],
    ["cycle.day-log.update", { fields: ["sexualActivity"] }],
    ["labResult.update", { issues: [{ path: ["value"] }] }],
    ["a.writer.of.tomorrow", { finding: "anything" }],
  ])("shows nothing %s says", (action, details) => {
    expect(new Set(Object.values(show(action, details)))).toEqual(
      new Set(["[withheld]"]),
    );
  });

  it("takes no words where a count or an id belongs", () => {
    expect(
      show("measurement.restore", {
        count: "two",
        entryId: "a sentence about somebody",
        skippedByReason: { duplicate: 2, note: "words" },
      }),
    ).toEqual({
      count: "[withheld]",
      entryId: "[withheld]",
      skippedByReason: { duplicate: 2, note: "[withheld]" },
    });
  });

  it("withholds details that are no object", () => {
    expect(presentAuditDetails("mood.restore", "plain", new Map())).toBe(
      "[withheld]",
    );
    expect(presentAuditDetails("mood.restore", null, new Map())).toBeNull();
  });
});

describe("the admin's view of an audit row about the server", () => {
  it("shows what the operator needs, bar a classification", () => {
    expect(
      show("devices.revoke", { deviceId: "d1", label: "Phone", mood: "LOW" }),
    ).toEqual({ deviceId: "d1", label: "Phone", mood: "[withheld]" });
    expect(
      show("integrations.parked", { integration: "oura", message: "401" }),
    ).toEqual({ integration: "oura", message: "401" });
  });

  it("names the account from its id, and nobody once it is gone", () => {
    const row = { ownerId: "u1", ownerUsername: "old-name", backupId: "b1" };
    const action = "admin.backups.download";
    expect(auditSubjectId(JSON.stringify(row))).toBe("u1");
    expect(show(action, row, [["u1", "robin"]])).toEqual({
      ownerId: "u1",
      backupId: "b1",
      username: "robin",
    });
    expect(show(action, row)).toEqual({ ownerId: "u1", backupId: "b1" });
  });
});

describe("the target filter of the admin's audit log", () => {
  it("matches outside the operator's rows on a whole id only", () => {
    const { OR } = auditTargetWhere("100%");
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
