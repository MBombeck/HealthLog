/**
 * A lab value written the way its source wrote it, against a real Postgres:
 * a CSV row in a unit the person added to the marker, a CSV row in another
 * unit under a marker with a neutral addition to its name, and the bounds of a
 * document read without a model, which the confirm step read a second time
 * without the document's decimal mark and stored a thousandfold.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { commitApprovedFact } from "@/lib/documents/commit";
import { LOCAL_PARSER_PROVIDER } from "@/lib/documents/inbound-constants";
import { encryptFactData } from "@/lib/documents/store";
import { textToStream } from "@/lib/import/csv-stream";
import { importLabsCsv } from "@/lib/import/labs-csv";
import { normaliseLabUnit } from "@/lib/labs/unit-normalise";
import { labsCsvQuerySchema } from "@/lib/validations/record-import";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const USER = "lab-notation-user";

beforeEach(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER, username: USER, timezone: "Europe/Berlin" },
  });
});

function importCsv(rows: string[], dryRun = false) {
  return importLabsCsv({
    userId: USER,
    tz: "Europe/Berlin",
    stream: textToStream(
      ["Analyt;Wert;Einheit;Datum;Referenz", ...rows].join("\n"),
    ),
    maxBytes: 1_000_000,
    query: labsCsvQuerySchema.parse({
      analyte: "0",
      value: "1",
      unit: "2",
      date: "3",
      referenceRange: "4",
      decimal: "comma",
      dateOrder: "dmy",
      dryRun: dryRun ? "1" : "0",
    }),
  });
}

describe("a CSV row", () => {
  it("is taken in a unit the person added to the marker", async () => {
    await prisma.biomarker.create({
      data: {
        userId: USER,
        name: "Leukozyten",
        unit: "10^3/µL",
        units: {
          create: {
            userId: USER,
            unit: "mil/mm3",
            unitNormalised: normaliseLabUnit("mil/mm3"),
            factor: 1,
          },
        },
      },
    });
    const row = ["Leukozyten;6,2;mil/mm3;01.03.2025;"];
    expect(await importCsv(row, true)).toMatchObject({ valid: 1, failed: 0 });
    expect(await importCsv(row)).toMatchObject({ inserted: 1, failed: 0 });
    expect(await prisma.labResult.findFirstOrThrow()).toMatchObject({
      value: 6.2,
      unit: "10^3/µL",
      sourceUnit: "mil/mm3",
    });
  });

  it("converts under a marker with a neutral addition to its name", async () => {
    await prisma.biomarker.create({
      data: { userId: USER, name: "Kreatinin (Serum)", unit: "mg/dL" },
    });
    expect(
      await importCsv(["Kreatinin;88,4;µmol/L;01.03.2025;"]),
    ).toMatchObject({ inserted: 1, failed: 0 });
    const stored = await prisma.labResult.findFirstOrThrow();
    expect(stored.value).toBeCloseTo(1, 2);
  });

  it("keeps the size of a grouped range", async () => {
    await importCsv(["Neuer Marker;1200;U/L;01.03.2025;1.000,0 - 2.500,0"]);
    expect(await prisma.labResult.findFirstOrThrow()).toMatchObject({
      sourceReferenceLow: 1000,
      sourceReferenceHigh: 2500,
    });
  });
});

it("a document read without a model keeps the bounds it was read with", async () => {
  const document = await prisma.inboundDocument.create({
    data: {
      userId: USER,
      filename: "report.pdf",
      mimeType: "application/pdf",
      byteSize: 10,
      contentEncrypted: Buffer.from("stand-in"),
      status: "EXTRACTED",
      providerType: LOCAL_PARSER_PROVIDER,
    },
  });
  const fact = await prisma.extractedFact.create({
    data: {
      documentId: document.id,
      userId: USER,
      factType: "OBSERVATION",
      confidence: 0.95,
      dataEncrypted: encryptFactData({
        label: "Folate",
        code: null,
        codeSystem: null,
        value: 2.9,
        valueText: null,
        unit: "ng/mL",
        referenceLow: 3,
        referenceHigh: 20,
        referenceText: "3.000 - 20.000",
        effectiveDate: "2025-03-01",
      }),
      provenanceEncrypted: Buffer.from("unused"),
    },
  });
  await commitApprovedFact(USER, fact, {}, document);
  expect(await prisma.labResult.findFirstOrThrow()).toMatchObject({
    value: 2.9,
    sourceReferenceLow: 3,
    sourceReferenceHigh: 20,
    sourceReferenceText: "3.000 - 20.000",
  });
});
