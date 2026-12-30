import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import type { OcrExtractedRowDto } from "@/lib/validations/labs-ocr";

import { markerChoices, markerIndexFromList } from "../marker-index";
import {
  chooseMarker,
  duplicateStands,
  renameReviewRow,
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

function render(
  row: OcrReviewRow,
  locale: "en" | "de" = "en",
  index = markerIndex,
) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <OcrRowEditor
        row={row}
        onChange={() => {}}
        markers={{ index, failed: false }}
      />
    </I18nProvider>,
  );
}

describe("the scan review's marker choice (D1223)", () => {
  it("keeps a renamed unitless text result as a suggestion instead of linking it", () => {
    const [row] = seedReviewRows(
      [
        {
          ...dto,
          analyte: "Unrecognised result",
          value: null,
          valueText: "Negative",
          unit: null,
        },
      ],
      null,
    );
    const renamed = renameReviewRow(row, "Bilirubin (Total)", markerIndex);
    expect(renamed.biomarkerId).toBeNull();
    const html = render(renamed);
    expect(html).toContain('data-slot="ocr-row-marker-choice"');
    expect(html).toContain("A new biomarker");
    expect(html).not.toContain("Links to existing");
  });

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
    expect(html).toContain("A new biomarker");
    expect(markerChoices(markerIndex, row.suggestions, "")).toEqual({
      suggested: dto.suggestions,
      own: [
        {
          biomarkerId: "bm-alp",
          name: "Alkaline Phosphatase",
          unit: "U/L",
        },
      ],
    });
  });

  it("offers the choice for a new name nothing resembles", () => {
    const [row] = seedReviewRows([{ ...dto, suggestions: [] }], null);
    expect(render(row)).toContain('data-slot="ocr-row-marker-choice"');
  });

  it("offers none to an account without a marker", () => {
    const [row] = seedReviewRows([{ ...dto, suggestions: [] }], null);
    const html = render(row, "en", markerIndexFromList([]));
    expect(html).toContain("New biomarker, will be created");
    expect(html).not.toContain('data-slot="ocr-row-marker-choice"');
  });

  it("searches names and aliases, and finds a hidden marker by its name", () => {
    const marker = markerIndex.markers[0];
    const index = {
      markers: [
        { ...marker, id: "a", name: "RDW-CV" },
        { ...marker, id: "b", name: "pH (Urin)" },
        { ...marker, id: "c", name: "pH (Speichel)", hidden: true },
      ],
      aliases: [
        { biomarkerId: "a", name: "Anisozytose", nameFolded: "anisozytose" },
      ],
    };
    const ids = (term: string) =>
      markerChoices(index, [], term).own.map((m) => m.biomarkerId);
    expect(ids("")).toEqual(["b", "a"]);
    expect(ids("rdw cv")).toEqual(["a"]);
    expect(ids("aniso")).toEqual(["a"]);
    expect(ids("PH")).toEqual(["c", "b"]);
    expect(ids("zink")).toEqual([]);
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
    expect(html).toContain("Alkaline Phosphatase (U/L)");
    expect(html).not.toContain("recognized as a common abbreviation");
    // The match can be wrong, so it is the preset of the same choice.
    expect(html).toContain('data-slot="ocr-row-marker-choice"');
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
    expect(render(row)).not.toContain('data-slot="ocr-row-marker-choice"');
  });

  it("offers the choice when another marker carries the printed name with more", () => {
    const marker = markerIndex.markers[0];
    const blood = { ...marker, id: "blood", name: "pH", unit: "" };
    const urine = { ...marker, id: "urine", name: "pH (urine)", unit: "" };
    const ferritin = { ...marker, id: "ferritin", name: "Ferritin", unit: "" };
    const alike = { ...marker, id: "alike", name: "Transferrin", unit: "" };
    const shown = (
      name: string,
      id: string,
      markers: (typeof marker)[],
      aliases: { biomarkerId: string; name: string; nameFolded: string }[] = [],
    ) => {
      const [row] = seedReviewRows(
        [
          {
            ...dto,
            analyte: name,
            unit: null,
            biomarkerId: id,
            matchKind: "name",
            suggestions: [],
            biomarkerMatch: "existing",
          },
        ],
        null,
      );
      return render(row, "en", { markers, aliases }).includes(
        'data-slot="ocr-row-marker-choice"',
      );
    };
    const all = [blood, urine, ferritin, alike];
    expect(shown("pH", "blood", all)).toBe(true);
    expect(shown("pH", "blood", [blood, { ...urine, hidden: true }])).toBe(
      false,
    );
    expect(shown("pH", "blood", [blood, ferritin])).toBe(false);
    // The longer name says which one it is, and a likeness is no doubt.
    expect(shown("pH (urine)", "urine", all)).toBe(false);
    expect(shown("Ferritin", "ferritin", all)).toBe(false);
    expect(
      shown(
        "pH",
        "blood",
        [blood, { ...urine, name: "Acidity" }],
        [{ biomarkerId: "urine", name: "pH Urin", nameFolded: "ph urin" }],
      ),
    ).toBe(true);
  });

  it("drops the duplicate warning when the value moves to another marker", () => {
    const [row] = seedReviewRows(
      [
        {
          ...dto,
          analyte: "pH",
          value: 7,
          unit: "U/L",
          biomarkerId: "bm-alp",
          matchKind: "name",
          suggestions: [],
          biomarkerMatch: "existing",
          markerUnit: "U/L",
          duplicateOf: "reading-1",
        },
      ],
      null,
    );
    expect(duplicateStands(row)).toBe(true);
    expect(row.confirmed).toBe(false);
    const warning = "A matching reading already exists";
    expect(render(row)).toContain(warning);

    const moved = chooseMarker(
      row,
      { biomarkerId: "other", unit: "U/L" },
      () => null,
    );
    expect(moved.confirmed).toBe(true);
    expect(render(moved)).not.toContain(warning);

    const back = chooseMarker(
      moved,
      { biomarkerId: "bm-alp", unit: "U/L" },
      () => null,
    );
    expect(back.confirmed).toBe(false);
    expect(render(back)).toContain(warning);
  });

  it("keeps the warning for a name nothing matched, compared by its spelling", () => {
    const [row] = seedReviewRows([{ ...dto, duplicateOf: "reading-1" }], null);
    const chosen = chooseMarker(row, dto.suggestions[0], lookup);
    expect(duplicateStands(chosen)).toBe(true);
    expect(chosen.confirmed).toBe(false);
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
