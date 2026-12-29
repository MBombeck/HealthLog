/**
 * Correcting a misread number on the scan review, key by key. The three
 * number fields were bound to the parsed number, so "1.08" arrived as 108 and
 * "1,08" as 8, and Save stored it.
 */
import { useState } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import type { OcrReviewRow } from "../ocr-review-types";
import { toCommitRow, validateReviewRow } from "../ocr-review-validation";
import { OcrRowEditor } from "../ocr-row-editor";

const ROW: OcrReviewRow = {
  key: "r-0",
  analyte: "TSH",
  value: null,
  valueText: null,
  unit: "mU/L",
  referenceLow: null,
  referenceHigh: null,
  referenceText: "0,4 - 4,0",
  takenAt: "2026-09-15",
  confidence: { analyte: 1, value: 1, unit: 1, range: 1 },
  biomarkerMatch: "new",
  markerUnit: null,
  markerAnalyteKey: null,
  markerUnits: [],
  duplicateOf: null,
  biomarkerId: null,
  matchKind: null,
  suggestions: [],
  chosenBiomarkerId: null,
  confirmed: true,
};

it.each(["1.08", "1,08"])(
  "stores %s as typed, in all three fields",
  async (typed) => {
    let row = ROW;
    function Harness() {
      const [state, setState] = useState(ROW);
      row = state;
      return (
        <OcrRowEditor
          row={state}
          onChange={setState}
          errors={validateReviewRow(state)}
        />
      );
    }
    const { screen } = await renderWithApp(<Harness />, { locale: "de" });
    const fields = screen.container.querySelectorAll<HTMLInputElement>(
      'input[inputmode="decimal"]',
    );
    expect(fields).toHaveLength(3);
    for (const field of fields) {
      await userEvent.click(field);
      await userEvent.keyboard(typed);
      expect(field.value).toBe(typed);
    }
    expect(toCommitRow(row)).toMatchObject({
      value: 1.08,
      referenceLow: 1.08,
      referenceHigh: 1.08,
    });

    // A bound that is no number blocks the row instead of dropping the bound.
    await userEvent.click(fields[2]);
    await userEvent.keyboard("x");
    expect(toCommitRow(row)).toBeNull();
    await expect
      .element(screen.getByText("Gib einen gültigen Wert ein."))
      .toBeVisible();
  },
);
