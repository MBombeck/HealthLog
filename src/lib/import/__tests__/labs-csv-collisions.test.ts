import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    biomarker: { findMany: vi.fn(), create: vi.fn(), findFirst: vi.fn() },
    biomarkerAlias: { findMany: vi.fn() },
    labResult: { findMany: vi.fn(), createMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db";
import { biomarkerFixture } from "@/lib/labs/__tests__/fixtures";
import { importLabsCsv } from "../labs-csv";
import { labsCsvQuerySchema } from "@/lib/validations/record-import";

const blood = biomarkerFixture();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.biomarker.findMany).mockResolvedValue([{ ...blood }]);
  vi.mocked(prisma.biomarkerAlias.findMany).mockResolvedValue([]);
  vi.mocked(prisma.labResult.findMany).mockResolvedValue([]);
  vi.mocked(prisma.biomarker.create).mockRejectedValue(
    new Error("unique constraint"),
  );
  vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(blood);
  vi.mocked(prisma.labResult.createMany).mockResolvedValue({ count: 2 });
});

describe("CSV name collisions", () => {
  it.each([
    { dryRun: false, existing: true },
    { dryRun: true, existing: true },
    { dryRun: false, existing: false },
    { dryRun: true, existing: false },
  ])(
    "reports a middle collision and continues, dryRun=$dryRun, existing=$existing",
    async ({ dryRun, existing }) => {
      if (!existing) {
        vi.mocked(prisma.biomarker.findMany).mockResolvedValue([]);
        vi.mocked(prisma.biomarker.create).mockResolvedValueOnce(blood);
      }
      const text =
        "analyte,value,unit,date\nGlucose,90,mg/dL,2026-01-01\nGlucose,Negative,,2026-01-01\nGlucose,100,mg/dL,2026-01-01\n";
      const out = await importLabsCsv({
        userId: "user-1",
        tz: "UTC",
        maxBytes: 10000,
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text));
            controller.close();
          },
        }),
        query: labsCsvQuerySchema.parse({
          analyte: 0,
          value: 1,
          unit: 2,
          date: 3,
          dryRun: dryRun ? "1" : "0",
        }),
      });
      expect(out).toMatchObject({
        rows: 3,
        valid: 2,
        inserted: 2,
        failed: 1,
        errors: [{ line: 3, reason: "name_taken", field: "analyte" }],
      });
      if (dryRun) {
        expect(out.preview).toHaveLength(2);
        expect(prisma.biomarker.create).not.toHaveBeenCalled();
        expect(prisma.labResult.createMany).not.toHaveBeenCalled();
      } else {
        expect(prisma.labResult.createMany).toHaveBeenCalledWith({
          data: [
            expect.objectContaining({ value: 90 }),
            expect.objectContaining({ value: 100 }),
          ],
        });
      }
    },
  );
});
