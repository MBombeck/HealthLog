import type { Biomarker, LabResult } from "@/generated/prisma/client";

/** Complete synthetic database rows for tests that exercise real lab logic. */
export function biomarkerFixture(
  overrides: Partial<Biomarker> = {},
): Biomarker {
  return {
    id: "bm-blood",
    userId: "user-1",
    name: "Glucose",
    unit: "mg/dL",
    analyteKey: "fasting-glucose",
    lowerBound: null,
    upperBound: null,
    contextEncrypted: null,
    panel: null,
    hidden: false,
    unitChangedAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

export function labResultFixture(
  overrides: Partial<LabResult> = {},
): LabResult {
  return {
    id: "lab-1",
    userId: "user-1",
    biomarkerId: "bm-blood",
    analyte: "Glucose",
    value: 90,
    valueText: null,
    unit: "mg/dL",
    panel: null,
    referenceLow: null,
    referenceHigh: null,
    sourceReferenceLow: null,
    sourceReferenceHigh: null,
    sourceReferenceText: null,
    sourceValue: null,
    sourceUnit: null,
    takenAt: new Date("2026-01-01T12:00:00.000Z"),
    source: "IMPORT",
    externalId: null,
    noteEncrypted: null,
    deletedAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}
