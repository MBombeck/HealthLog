import { describe, expect, it } from "vitest";

import type { OcrReviewRow } from "../ocr-review-types";
import { collectRowErrors, readingConversion } from "../ocr-review-validation";
import {
  confirmSameUnit,
  draftFor,
  mergeMarkerUnits,
  pendingUnits,
  unitsToSave,
  withBaseUnits,
  withDraft,
  withPendingUnits,
  type FactorDrafts,
} from "../use-ocr-marker-units";

const row = (key: string, value: number): OcrReviewRow => ({
  key,
  analyte: "Erythrocytes",
  value,
  valueText: null,
  unit: "mil/mm3",
  referenceLow: null,
  referenceHigh: null,
  referenceText: null,
  takenAt: "2026-12-01",
  confidence: { analyte: 1, value: 1, unit: 1, range: 1 },
  biomarkerMatch: "existing",
  markerUnit: "10^3/µL",
  markerAnalyteKey: null,
  markerUnits: [{ unit: "/pL", factor: 1000 }],
  duplicateOf: null,
  biomarkerId: "bm-rbc",
  matchKind: "name",
  suggestions: [],
  chosenBiomarkerId: null,
  confirmed: false,
});

describe("factors typed on the scan review (#1785)", () => {
  it("a factor typed on one row converts every row of the marker in that unit", () => {
    const rows = [row("a", 4.6), row("b", 4.8)];
    const drafts = withDraft(new Map(), "bm-rbc", "mil/mm3", "1000");
    const reviewed = withPendingUnits(rows, pendingUnits(drafts, "en"));

    expect(reviewed.map((r) => readingConversion(r)?.value)).toEqual([
      4600, 4800,
    ]);
    // Both rows read the one factor back for their field.
    expect(reviewed.map((r) => draftFor(drafts, r)?.raw)).toEqual([
      "1000",
      "1000",
    ]);
    // Neither is blocked any more once ticked.
    const ticked = confirmSameUnit(reviewed, reviewed[0]!);
    expect(ticked.every((r) => r.confirmed)).toBe(true);
    expect(collectRowErrors(ticked).size).toBe(0);
  });

  it("a corrected factor replaces the first on both rows, not only one", () => {
    const rows = [row("a", 4.6), row("b", 4.8)];
    let drafts: FactorDrafts = withDraft(new Map(), "bm-rbc", "mil/mm3", "1");
    drafts = withDraft(drafts, "bm-rbc", "mil/mm3", "1000");
    const reviewed = withPendingUnits(rows, pendingUnits(drafts, "en"));
    expect(reviewed.map((r) => readingConversion(r)?.value)).toEqual([
      4600, 4800,
    ]);
  });

  it("keeps the marker's own units and adds the typed one onto them", () => {
    const pending = pendingUnits(
      withDraft(new Map(), "bm-rbc", "mil/mm3", "1000"),
      "en",
    );
    // The server's set at Save, which another row's save may have grown.
    const server = [
      { unit: "/pL", factor: 1000 },
      { unit: "T/L", factor: 1000 },
    ];
    expect(mergeMarkerUnits(server, pending.get("bm-rbc")!)).toEqual([
      { unit: "/pL", factor: 1000 },
      { unit: "T/L", factor: 1000 },
      { unit: "mil/mm3", factor: 1000 },
    ]);
  });

  it("holds no unit for a factor that is not a number above zero", () => {
    expect(
      pendingUnits(withDraft(new Map(), "bm-rbc", "mil/mm3", "0"), "en").size,
    ).toBe(0);
    expect(
      pendingUnits(withDraft(new Map(), "bm-rbc", "mil/mm3", ""), "en").size,
    ).toBe(0);
  });

  it("an edit keeps the marker's own units in the review's state", () => {
    const base = row("a", 4.6);
    const [shown] = withPendingUnits(
      [base],
      pendingUnits(withDraft(new Map(), "bm-rbc", "mil/mm3", "1000"), "en"),
    );
    const edited = withBaseUnits(base, { ...shown!, value: 4.7 });
    expect(edited.value).toBe(4.7);
    expect(edited.markerUnits).toEqual(base.markerUnits);
  });

  it("leaves a likely duplicate unticked", () => {
    const rows = [row("a", 4.6), { ...row("b", 4.6), duplicateOf: "lr-1" }];
    const ticked = confirmSameUnit(rows, rows[0]!);
    expect(ticked.map((r) => r.confirmed)).toEqual([true, false]);
  });

  it("adds a unit to the marker only when a saved row is in it", () => {
    const pending = pendingUnits(
      withDraft(new Map(), "bm-rbc", "mil/mm3", "1000"),
      "en",
    );
    expect(unitsToSave(pending, [row("a", 4.6)])).toEqual(
      new Map([["bm-rbc", [{ unit: "mil/mm3", factor: 1000 }]]]),
    );
    expect(unitsToSave(pending, []).size).toBe(0);
  });
});
