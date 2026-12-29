import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { useState } from "react";

import type { MarkerIndex } from "@/lib/labs/marker-name-match";
import type { OcrExtractedRowDto } from "@/lib/validations/labs-ocr";

import { markerIndexFromList } from "../marker-index";
import { renderWithApp } from "../../../../tests/browser/render";
import { seedReviewRows, type OcrReviewRow } from "../ocr-review-types";
import { toCommitRow } from "../ocr-review-validation";
import { MarkerMatchField } from "../marker-match-field";
import { OcrRowEditor } from "../ocr-row-editor";
import type { BiomarkerDto } from "../types";

const names = [
  ["bm-rdw", "RDW-CV", "%"],
  ["bm-ph-urine", "pH (Urin)", ""],
  ["bm-ph-blood", "pH (Blut)", ""],
  ["bm-zinc", "Zink", "µmol/L"],
] as const;

const index = markerIndexFromList(
  names.map(
    ([id, name, unit]) =>
      ({
        id,
        name,
        unit,
        lowerBound: null,
        upperBound: null,
        panel: null,
        analyteKey: null,
        hidden: false,
        aliases: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }) as unknown as BiomarkerDto,
  ),
);

const scanned: OcrExtractedRowDto = {
  analyte: "Erythrozytenverteilungsbreite",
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

let row: OcrReviewRow;

function Row({
  dto,
  markers = index,
}: {
  dto: OcrExtractedRowDto;
  markers?: MarkerIndex;
}) {
  const [state, setState] = useState(() => seedReviewRows([dto], null)[0]);
  return (
    <OcrRowEditor
      row={state}
      onChange={(next) => {
        row = next;
        setState(next);
      }}
      markers={{ index: markers, failed: false }}
    />
  );
}

describe("choosing the marker of a scanned value (#2231)", () => {
  afterEach(async () => {
    await page.viewport(1280, 900);
  });

  it("reaches a marker no suggestion named, through the search", async () => {
    await page.viewport(390, 844);
    const { screen } = await renderWithApp(<Row dto={scanned} />);
    const field = screen.getByRole("combobox", { name: "Belongs to" });
    await expect.element(field).toHaveTextContent("A new biomarker");

    await field.click();
    await page.getByPlaceholder("Search biomarkers").fill("rdw");
    expect(page.getByRole("button", { name: "Zink" }).elements()).toHaveLength(
      0,
    );
    await page.getByRole("button", { name: "RDW-CV (%)" }).click();

    await expect.element(field).toHaveTextContent("RDW-CV (%)");
    expect(toCommitRow(row)).toMatchObject({
      analyte: scanned.analyte,
      biomarkerId: "bm-rdw",
    });

    // And back to a new one.
    await field.click();
    await page.getByRole("button", { name: "A new biomarker" }).click();
    expect(toCommitRow(row)).not.toHaveProperty("biomarkerId");
  });

  it("lists the suggestions above the other markers, each once", async () => {
    const { screen } = await renderWithApp(
      <Row
        dto={{
          ...scanned,
          analyte: "pH",
          suggestions: [
            {
              biomarkerId: "bm-ph-urine",
              name: "pH (Urin)",
              unit: "",
              matchKind: "similar",
            },
          ],
        }}
      />,
    );
    await screen.getByRole("combobox", { name: "Belongs to" }).click();
    const part = (name: string) =>
      page.getByRole("group", { name }).getByRole("button");
    await expect.element(part("Suggestions")).toHaveTextContent("pH (Urin)");
    expect(
      part("Biomarkers")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["pH (Blut)", "RDW-CV (%)", "Zink (µmol/L)"]);
  });

  it.each([
    ["pH", "pH (urine)"],
    ["Kreatinin", "Urinkreatinin"],
  ])("moves a value printed %s to the marker %s", async (...pair) => {
    const [blood, urine] = pair.map((name) => ({
      ...index.markers[1],
      id: name,
      name,
    }));
    const { screen } = await renderWithApp(
      <Row
        dto={{
          ...scanned,
          analyte: blood.name,
          biomarkerId: blood.id,
          matchKind: "name",
          biomarkerMatch: "existing",
          markerUnit: "",
        }}
        markers={{ markers: [blood, urine], aliases: [] }}
      />,
    );
    await screen.getByRole("combobox", { name: "Belongs to" }).click();
    await page
      .getByRole("group", { name: "Suggestions" })
      .getByRole("button", { name: urine.name })
      .click();
    expect(row.chosenBiomarkerId).toBe(urine.id);
  });

  it("tells markers still loading and markers not read from no match", async () => {
    const field = (failed: boolean) => (
      <MarkerMatchField
        matched={null}
        analyte="Zn"
        suggestions={[]}
        markers={{ index: null, failed }}
        chosenId={null}
        onChoose={() => {}}
        slot="field"
      />
    );
    const loading = await renderWithApp(field(false));
    await loading.screen.getByRole("combobox", { name: "Belongs to" }).click();
    await expect
      .element(page.getByPlaceholder("Search biomarkers"))
      .toBeVisible();
    expect(page.getByText("No matching biomarkers").elements()).toHaveLength(0);
    await loading.screen.unmount();

    const failed = await renderWithApp(field(true));
    await failed.screen.getByRole("combobox", { name: "Belongs to" }).click();
    await expect
      .element(page.getByText("Could not load biomarkers"))
      .toBeVisible();
  });

  it("moves a value the scan matched to the wrong marker", async () => {
    const { screen } = await renderWithApp(
      <Row
        dto={{
          ...scanned,
          analyte: "Zn",
          biomarkerId: "bm-ph-blood",
          matchKind: "alias",
          biomarkerMatch: "existing",
          markerUnit: "",
        }}
      />,
    );
    const field = screen.getByRole("combobox", { name: "Belongs to" });
    await expect.element(field).toHaveTextContent("pH (Blut)");
    await field.click();
    await page.getByRole("button", { name: "Zink (µmol/L)" }).click();
    expect(toCommitRow({ ...row, unit: "µmol/L" })).toMatchObject({
      biomarkerId: "bm-zinc",
    });
  });
});
