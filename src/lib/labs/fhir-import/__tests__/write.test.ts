import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    biomarker: { findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn() },
    biomarkerAlias: { findMany: vi.fn() },
    labResult: { findMany: vi.fn(), createManyAndReturn: vi.fn() },
    labResultImportKey: { findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import {
  biomarkerFixture,
  labResultFixture,
} from "@/lib/labs/__tests__/fixtures";
import { mapFhirLabRecord } from "../map-observation";
import { writeFhirLabReadings } from "../write";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("FHIR lab writes with name collisions", () => {
  it("fails only the colliding middle text reading and writes the surrounding readings", async () => {
    const blood = biomarkerFixture();
    vi.mocked(prisma.biomarker.findMany).mockResolvedValue([blood]);
    vi.mocked(prisma.biomarkerAlias.findMany).mockResolvedValue([]);
    vi.mocked(prisma.labResult.findMany).mockResolvedValue([]);
    vi.mocked(prisma.labResultImportKey.findMany).mockResolvedValue([]);
    vi.mocked(prisma.biomarker.create).mockRejectedValue(
      new Error("unique constraint"),
    );
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(blood);

    const readings = [90, null, 100].map((value, index) => {
      const mapped = mapFhirLabRecord({
        identifier: `record-${index}`,
        sourceURL: "https://clinic.example.test/fhir",
        fhirVersion: "4.0.1",
        resource: {
          resourceType: "Observation",
          id: `record-${index}`,
          status: "final",
          category: [{ coding: [{ code: "laboratory" }] }],
          code: { text: "Glucose" },
          effectiveDateTime: "2026-01-01T12:00:00Z",
          ...(value === null
            ? { valueString: "Negative" }
            : { valueQuantity: { value, unit: "mg/dL" } }),
        },
      });
      if (mapped.kind !== "reading") throw new Error("expected a reading");
      return mapped.reading;
    });
    vi.mocked(prisma.labResult.createManyAndReturn).mockResolvedValue([
      labResultFixture({ externalId: readings[0].externalId }),
      labResultFixture({
        id: "lab-2",
        value: 100,
        externalId: readings[2].externalId,
      }),
    ]);

    const result = await writeFhirLabReadings({
      userId: "user-1",
      tz: "UTC",
      readings,
    });
    expect(result).toMatchObject({
      inserted: 2,
      failed: 1,
      statuses: [
        { status: "inserted" },
        { status: "failed", reason: "name_taken" },
        { status: "inserted" },
      ],
    });
    expect(prisma.labResult.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ value: 90, biomarkerId: blood.id }),
        expect.objectContaining({ value: 100, biomarkerId: blood.id }),
      ],
      skipDuplicates: true,
      select: { externalId: true },
    });
  });
});
