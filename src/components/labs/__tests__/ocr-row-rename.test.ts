import { describe, expect, it } from "vitest";

import {
  OCR_ANALYTE_MAX,
  type OcrExtractedRowDto,
} from "@/lib/validations/labs-ocr";

import { markerIndexFromList } from "../marker-index";
import {
  chooseMarker,
  renameReviewRow,
  seedReviewRows,
} from "../ocr-review-types";
import { toCommitRow } from "../ocr-review-validation";
import type { BiomarkerDto } from "../types";

function dto(name: string, id: string, extra: Partial<BiomarkerDto> = {}) {
  return {
    id,
    name,
    unit: "%",
    lowerBound: null,
    upperBound: null,
    panel: null,
    analyteKey: null,
    hidden: false,
    aliases: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as BiomarkerDto;
}

const scanned: OcrExtractedRowDto = {
  analyte: "Red cell distribution width (RDW)",
  value: 13.1,
  valueText: null,
  unit: "%",
  referenceLow: null,
  referenceHigh: null,
  referenceText: null,
  takenAt: "2026-06-01",
  confidence: { analyte: 1, value: 1, unit: 1, range: 1 },
  biomarkerMatch: "new",
  markerUnit: null,
  markerAnalyteKey: null,
  markerUnits: [],
  duplicateOf: null,
  biomarkerId: null,
  matchKind: null,
  suggestions: [],
};

const index = markerIndexFromList([
  dto("RDW-CV", "bm-rdw"),
  dto("pH (Urin)", "bm-ph-urine", { unit: "", aliases: ["Urin-pH"] }),
  dto("pH (Blut)", "bm-ph-blood", { unit: "" }),
]);

describe("a renamed scan row follows its new name (#2231)", () => {
  const [row] = seedReviewRows([scanned], null);

  it("takes the further units of the marker it goes to, and none for a new one", () => {
    const units = [{ unit: "ratio", factor: 100 }];
    const withUnits = markerIndexFromList([dto("RDW-CV", "bm-rdw", { units })]);
    const next = renameReviewRow(row, "RDW-CV", withUnits);
    expect(next.markerUnits).toEqual(units);
    expect(renameReviewRow(next, "Zink", withUnits).markerUnits).toEqual([]);
  });

  it("links an account marker typed by its name, spelling aside", () => {
    const next = renameReviewRow(row, "rdw cv", index);
    expect(next.analyte).toBe("rdw cv");
    expect(next.biomarkerId).toBe("bm-rdw");
    expect(next.matchKind).toBe("name");
    expect(next.biomarkerMatch).toBe("existing");
    expect(next.markerUnit).toBe("%");
    expect(next.suggestions).toEqual([]);
  });

  it("links through an alias, so the specimen the account named is kept", () => {
    const next = renameReviewRow(row, "Urin-pH", index);
    expect(next.biomarkerId).toBe("bm-ph-urine");
    expect(next.matchKind).toBe("alias");
  });

  it("offers the account's markers alike to a name that does not resolve", () => {
    const next = renameReviewRow(row, "pH", index);
    expect(next.biomarkerId).toBeNull();
    expect(next.biomarkerMatch).toBe("new");
    expect(next.suggestions.map((s) => s.biomarkerId).sort()).toEqual([
      "bm-ph-blood",
      "bm-ph-urine",
    ]);
  });

  it("returns to what the scan found when the printed name is restored", () => {
    const away = renameReviewRow(row, "RDW-CV", index);
    const back = renameReviewRow(away, scanned.analyte, index);
    expect(back.biomarkerId).toBeNull();
    expect(back.suggestions).toEqual(row.suggestions);
    expect(back.biomarkerMatch).toBe("new");
  });

  it("drops a choice made for the old name", () => {
    const chose = {
      ...row,
      chosenBiomarkerId: "bm-rdw",
      biomarkerMatch: "existing" as const,
    };
    expect(renameReviewRow(chose, "pH", index).chosenBiomarkerId).toBeNull();
  });

  it("only edits the text while the account's markers are not loaded", () => {
    const next = renameReviewRow(row, "RDW-CV", null);
    expect(next).toMatchObject({ ...row, analyte: "RDW-CV" });
    // The printed name survives a rename made before the markers arrived.
    expect(renameReviewRow(next, "RDW-CV", index).scanned?.analyte).toBe(
      scanned.analyte,
    );
  });
});

describe("a retyped row says what the report prints (#2231)", () => {
  const [row] = seedReviewRows([scanned], null);

  it("sends the printed name beside the typed one", () => {
    expect(toCommitRow(renameReviewRow(row, "RDW-CV", index))).toMatchObject({
      analyte: "RDW-CV",
      printedName: scanned.analyte,
    });
  });

  it("sends it with a marker picked after the rename too", () => {
    const renamed = renameReviewRow(row, "Verteilung", index);
    const picked = chooseMarker(
      renamed,
      { biomarkerId: "bm-rdw", unit: "%" },
      () => null,
    );
    expect(toCommitRow(picked)).toMatchObject({
      biomarkerId: "bm-rdw",
      printedName: scanned.analyte,
    });
  });

  it("sends none while the name is the printed one, spelling aside", () => {
    expect(toCommitRow(row)).not.toHaveProperty("printedName");
    const back = renameReviewRow(
      renameReviewRow(row, "RDW-CV", index),
      "red cell distribution width (rdw)",
      index,
    );
    expect(toCommitRow(back)).not.toHaveProperty("printedName");
  });

  it("leaves out a printed name too long to store", () => {
    const [long] = seedReviewRows(
      [{ ...scanned, analyte: "x".repeat(OCR_ANALYTE_MAX + 1) }],
      null,
    );
    expect(
      toCommitRow(renameReviewRow(long, "RDW-CV", index)),
    ).not.toHaveProperty("printedName");
  });
});
