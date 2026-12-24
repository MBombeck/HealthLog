import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import type { OcrExtractedRowDto } from "@/lib/validations/labs-ocr";

import {
  chooseMarker,
  markerIndexFromList,
  seedReviewRows,
  type OcrReviewRow,
} from "../ocr-review-types";
import { toCommitRow } from "../ocr-review-validation";
import { OcrRowEditor } from "../ocr-row-editor";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de");

const dto: OcrExtractedRowDto = {
  analyte: "Bilirubin ges.",
  value: 0.8,
  valueText: null,
  unit: "mg/dL",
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
  suggestions: [
    {
      biomarkerId: "bm-bili",
      name: "Bilirubin (Total)",
      unit: "µmol/L",
      matchKind: "similar",
    },
  ],
};

const markerIndex = markerIndexFromList(
  (
    [
      ["bm-bili", "Bilirubin (Total)", "µmol/L", "bilirubin-total"],
      ["bm-alp", "Alkaline Phosphatase", "U/L", null],
    ] as const
  ).map(([id, name, unit, analyteKey]) => ({
    id,
    name,
    unit,
    lowerBound: null,
    upperBound: null,
    panel: null,
    analyteKey,
    hasContext: false,
    context: null,
    hidden: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  })),
);
const lookup = (id: string) =>
  markerIndex.markers.find((m) => m.id === id) ?? null;

function render(row: OcrReviewRow, locale: "en" | "de" = "en") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <OcrRowEditor row={row} onChange={() => {}} markerIndex={markerIndex} />
    </I18nProvider>,
  );
}

describe("the scan review's marker choice (D1223)", () => {
  it("seeds the match and the suggestions, with nothing chosen", () => {
    const [row] = seedReviewRows([dto], null);
    expect(row).toMatchObject({
      biomarkerId: null,
      matchKind: null,
      chosenBiomarkerId: null,
      suggestions: dto.suggestions,
    });
  });

  it("reads a scan from before the fields existed as no match", () => {
    const legacy = { ...dto } as Partial<OcrExtractedRowDto>;
    delete legacy.biomarkerId;
    delete legacy.matchKind;
    delete legacy.suggestions;
    const [row] = seedReviewRows([legacy as OcrExtractedRowDto], null);
    expect(row.suggestions).toEqual([]);
    expect(row.biomarkerId).toBeNull();
  });

  it("offers the suggestions and a new marker, new by default", () => {
    const [row] = seedReviewRows([dto], null);
    const html = render(row);
    expect(html).toContain('data-slot="ocr-row-marker-choice"');
    expect(html).toContain("Bilirubin (Total) (µmol/L)");
    expect(html).toContain("A new biomarker");
    expect(html).toMatch(/<option value="" selected="">/);
  });

  it("names the matched marker when the report prints another name", () => {
    const [row] = seedReviewRows(
      [
        {
          ...dto,
          analyte: "Alk.P",
          biomarkerId: "bm-alp",
          matchKind: "catalog",
          suggestions: [],
          biomarkerMatch: "existing",
          markerUnit: "U/L",
        },
      ],
      null,
    );
    const html = render(row);
    expect(html).toContain("Links to existing Alkaline Phosphatase");
    expect(html).not.toContain("recognized as a common abbreviation");
    expect(html).not.toContain('data-slot="ocr-row-marker-choice"');
  });

  it("says nothing when the marker carries the printed name", () => {
    const [row] = seedReviewRows(
      [
        {
          ...dto,
          analyte: "Alkaline phosphatase",
          biomarkerId: "bm-alp",
          matchKind: "name",
          suggestions: [],
          biomarkerMatch: "existing",
          markerUnit: "U/L",
        },
      ],
      null,
    );
    expect(render(row)).not.toContain('data-slot="ocr-row-marker-matched"');
  });

  it("files a chosen row under the marker, judged in its unit", () => {
    const [row] = seedReviewRows([dto], null);
    const chosen = chooseMarker(row, dto.suggestions[0], (id) => lookup(id));
    expect(chosen).toMatchObject({
      chosenBiomarkerId: "bm-bili",
      biomarkerMatch: "existing",
      markerUnit: "µmol/L",
      markerAnalyteKey: "bilirubin-total",
      markerUnits: [],
    });
    expect(toCommitRow(chosen)).toMatchObject({ biomarkerId: "bm-bili" });

    const back = chooseMarker(chosen, null, () => null);
    expect(back).toMatchObject({
      chosenBiomarkerId: null,
      biomarkerMatch: "new",
      markerUnit: null,
    });
    expect(toCommitRow(back)).not.toHaveProperty("biomarkerId");
  });

  it("sends no marker for an automatic match", () => {
    const [row] = seedReviewRows(
      [{ ...dto, biomarkerId: "bm-alp", matchKind: "alias", suggestions: [] }],
      null,
    );
    expect(toCommitRow(row)).not.toHaveProperty("biomarkerId");
  });
});
