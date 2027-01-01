/**
 * A file with many of a person's own doses reads those doses once, not once
 * per entry: a file may hold 50,000.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

const doses = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    vaccinationRecord: doses,
    fhirImportedResource: {
      findUnique: async () => null,
      findFirst: async () => null,
      findMany: async () => [],
    },
  },
}));
vi.mock("@/lib/import/file-import/write-measurements", () => ({
  writeImportedMeasurements: async () => undefined,
}));

import { immunizationResourceId } from "@/lib/fhir/immunization-mapping";
import { RecordFileImportTally } from "@/lib/import/file-import/tally";

import { importFhirBundleFile } from "../import";

it("reads the person's doses once for the whole file", async () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  doses.findMany.mockResolvedValue(rows);
  const dir = mkdtempSync(join(tmpdir(), "fhir-doses-"));
  const path = join(dir, "upload.bin");
  const tally = new RecordFileImportTally("fhir_bundle");
  const duplicate = vi.spyOn(tally, "duplicate");
  writeFileSync(
    path,
    JSON.stringify({
      resourceType: "Bundle",
      type: "collection",
      entry: rows.map(({ id }) => ({
        resource: {
          resourceType: "Immunization",
          id: immunizationResourceId(id),
          status: "completed",
          vaccineCode: { text: "Tetanus" },
          occurrenceDateTime: "2020-01-01",
        },
      })),
    }),
  );
  try {
    await importFhirBundleFile({ userId: "u", path, tz: "UTC", tally });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(duplicate).toHaveBeenCalledTimes(rows.length);
  expect(doses.findMany).toHaveBeenCalledTimes(1);
});
