/**
 * What a lab review learns from the name a report prints, driven through the
 * shipped routes against real SQL. A marker remembers another spelling so the
 * next report matches on its own, except a name that leaves out the specimen
 * the marker states: a report's bare "pH", filed under "pH (urine)" once,
 * would send the next blood pH there without asking. The lab scan and the
 * review of a stored document learn by the same rule, so both are here.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST as confirmFacts } from "@/app/api/documents/inbound/[id]/confirm/route";
import { PATCH as editFact } from "@/app/api/documents/inbound/[id]/facts/[factId]/route";
import { POST as commitScan } from "@/app/api/labs/ocr/commit/route";
import { encryptFactData, encryptFactProvenance } from "@/lib/documents/store";
import { annotateRow } from "@/lib/labs/ocr-extract";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY = "2026-06-10";

let userId: string;
let owner: RouteAuth;

beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "UTC" });
  userId = user.id;
  owner = await makeSession(user);
});

const marker = (name: string, unit = "pH") =>
  prisma.biomarker.create({ data: { userId, name, unit } });

const aliases = () =>
  prisma.biomarkerAlias.findMany({
    select: { name: true, biomarkerId: true },
  });

type Commit = {
  inserted: Array<{ id: string; biomarkerId: string; analyte: string }>;
  skipped: Array<{ analyte: string; reason: string }>;
};

const commit = (...rows: Array<Record<string, unknown>>) =>
  callRoute<Commit>(commitScan, {
    method: "POST",
    route: "/api/labs/ocr/commit",
    body: { rows: rows.map((row) => ({ takenAt: DAY, unit: "pH", ...row })) },
    auth: owner,
  });

const scanned = (analyte: string, unit = "pH") =>
  annotateRow(
    userId,
    {
      analyte,
      value: 7.4,
      valueText: null,
      unit,
      referenceLow: null,
      referenceHigh: null,
      referenceText: null,
      takenAt: "2026-07-01",
      confidence: { analyte: 1, value: 1, unit: 1, range: 1 },
    },
    null,
    "UTC",
  );

describe("the lab scan", () => {
  it("files a picked pH under the urine marker without learning the bare name", async () => {
    const urine = await marker("pH (Urin)");
    const res = await commit({
      analyte: "pH",
      value: 5.5,
      biomarkerId: urine.id,
    });
    expect(res.data.inserted).toMatchObject([
      { biomarkerId: urine.id, analyte: "pH (Urin)" },
    ]);
    expect(await aliases()).toEqual([]);

    // The next report asks again instead of filing its blood pH there.
    const next = await scanned("pH");
    expect(next.biomarkerId).toBeNull();
    expect(next.suggestions[0]?.biomarkerId).toBe(urine.id);
  });

  it("does not learn it either when the marker's name is typed over the printed one", async () => {
    const urine = await marker("pH (Urin)");
    const res = await commit({
      analyte: "pH (Urin)",
      printedName: "pH",
      value: 5.5,
    });
    expect(res.data.inserted).toMatchObject([{ biomarkerId: urine.id }]);
    expect(await aliases()).toEqual([]);
  });

  it("learns a printed name that states the specimen in its own words", async () => {
    const urine = await marker("pH (Urin)");
    await commit({
      analyte: "pH (Urin)",
      printedName: "U-pH",
      value: 5.5,
    });
    expect(await aliases()).toEqual([{ name: "U-pH", biomarkerId: urine.id }]);
    expect(await scanned("U-pH")).toMatchObject({
      biomarkerId: urine.id,
      matchKind: "alias",
    });
  });

  it("learns a printed name for a marker that states no specimen", async () => {
    const rdw = await marker("RDW-CV", "%");
    const printed = "Red cell distribution width (RDW)";
    await commit({
      analyte: "RDW-CV",
      printedName: printed,
      value: 13.1,
      unit: "%",
    });
    expect(await aliases()).toEqual([{ name: printed, biomarkerId: rdw.id }]);
  });
});

/**
 * "Bilirubin" arrives at the total one through the catalog. Moving one value
 * to the direct one (a line read too short) must not move the next report's.
 */
async function bilirubinMarkers() {
  const total = await marker("Bilirubin gesamt", "mg/dL");
  const direct = await marker("Bilirubin direkt", "mg/dL");
  return { total, direct };
}

const nextBilirubinGoesTo = async (id: string) => {
  expect(await aliases()).toEqual([]);
  expect(await scanned("Bilirubin", "mg/dL")).toMatchObject({
    biomarkerId: id,
    matchKind: "catalog",
  });
  const next = await commit({
    analyte: "Bilirubin",
    value: 0.9,
    unit: "mg/dL",
    takenAt: "2026-07-01",
  });
  expect(next.data.inserted).toMatchObject([{ biomarkerId: id }]);
};

describe("a value moved away from the marker its name belongs to", () => {
  it("in the lab scan leaves the name where it was", async () => {
    const { total, direct } = await bilirubinMarkers();
    const res = await commit({
      analyte: "Bilirubin",
      value: 0.2,
      unit: "mg/dL",
      biomarkerId: direct.id,
    });
    expect(res.data.inserted).toMatchObject([{ biomarkerId: direct.id }]);
    await nextBilirubinGoesTo(total.id);
  });
});

describe("the review of a stored document", () => {
  async function stagedPh(label = "pH", unit = "pH") {
    const document = await prisma.inboundDocument.create({
      data: {
        userId,
        kind: "LAB_RESULT",
        filename: "report.pdf",
        mimeType: "application/pdf",
        byteSize: 10,
        contentEncrypted: new Uint8Array([1, 2, 3]),
      },
    });
    const data = {
      label,
      code: null,
      codeSystem: null,
      value: 5.5,
      valueText: null,
      unit,
      referenceLow: null,
      referenceHigh: null,
      referenceText: null,
      effectiveDate: DAY,
    };
    const fact = await prisma.extractedFact.create({
      data: {
        userId,
        documentId: document.id,
        factType: "OBSERVATION",
        status: "PENDING",
        confidence: 0.95,
        needsReview: false,
        dataEncrypted: encryptFactData(data),
        provenanceEncrypted: encryptFactProvenance({
          sourceText: "pH 5.5",
          anchored: true,
          sourceOffset: 0,
          page: 1,
          confidence: 0.95,
        }),
      },
    });
    return { documentId: document.id, factId: fact.id, data };
  }

  const confirm = (documentId: string, decision: Record<string, unknown>) =>
    callRoute<{ approved: unknown[] }>(confirmFacts, {
      method: "POST",
      route: "/api/documents/inbound/{id}/confirm",
      params: { id: documentId },
      body: { decisions: [{ action: "approve", ...decision }] },
      auth: owner,
    });

  it("learns nothing from a pH picked for the urine marker", async () => {
    const urine = await marker("pH (Urin)");
    const { documentId, factId } = await stagedPh();
    const res = await confirm(documentId, { factId, biomarkerId: urine.id });
    expect(res.data.approved).toHaveLength(1);
    expect(await prisma.labResult.findFirst()).toMatchObject({
      biomarkerId: urine.id,
    });
    expect(await aliases()).toEqual([]);
  });

  it("learns nothing from a pH the marker's name was typed over", async () => {
    const urine = await marker("pH (Urin)");
    const { documentId, factId, data } = await stagedPh();
    const edited = await callRoute(editFact, {
      method: "PATCH",
      route: "/api/documents/inbound/{id}/facts/{factId}",
      params: { id: documentId, factId },
      body: { factType: "OBSERVATION", ...data, label: "pH (Urin)" },
      auth: owner,
    });
    expect(edited.data).toMatchObject({
      biomarkerId: urine.id,
      data: { label: "pH (Urin)", printedLabel: "pH" },
    });
    const res = await confirm(documentId, { factId });
    expect(res.data.approved).toHaveLength(1);
    expect(await aliases()).toEqual([]);
  });

  it("leaves the name where it was when a value is moved to another marker", async () => {
    const { total, direct } = await bilirubinMarkers();
    const { documentId, factId } = await stagedPh("Bilirubin", "mg/dL");
    const res = await confirm(documentId, { factId, biomarkerId: direct.id });
    expect(res.data.approved).toHaveLength(1);
    await nextBilirubinGoesTo(total.id);
  });
});
