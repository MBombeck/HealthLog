import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { LabHistoryList } from "../lab-history-list";
import type { LabResultDto } from "../types";

/** A reading stored without its unit, after its marker got another (#1785). */
const reading: LabResultDto = {
  id: "l",
  biomarkerId: "b",
  panel: null,
  analyte: "Glucose",
  value: 104,
  valueText: null,
  unit: "",
  converted: false,
  sourceValue: null,
  sourceUnit: null,
  referenceLow: null,
  referenceHigh: null,
  catalogReferenceLow: null,
  catalogReferenceHigh: null,
  sourceReferenceLow: null,
  sourceReferenceHigh: null,
  sourceReferenceText: null,
  printedReferenceText: null,
  referenceOrigin: null,
  referenceDivergesFromCatalog: false,
  takenAt: "2026-12-20T08:00:00.000Z",
  source: "MANUAL",
  hasNote: false,
  rangeStatus: "unknown",
  createdAt: "2026-12-20T08:00:00.000Z",
  updatedAt: "2026-12-20T08:00:00.000Z",
};

const api = () =>
  stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("GET", "/api/labs/l", {
      data: { ...reading, note: null },
    })
    .on("PUT", "/api/labs/l", { data: reading });

afterEach(async () => page.viewport(1280, 900));

describe("a reading without its unit", () => {
  it("asks for it, filled with nothing, and sends it", async () => {
    await page.viewport(390, 844);
    const fetches = api();
    const { screen } = await renderWithApp(
      <LabHistoryList readings={[reading]} markerUnit="mmol/L" />,
    );
    await expect.element(screen.getByText("104").first()).toBeVisible();
    expect(document.body.textContent).not.toContain("mmol/L");

    await screen.getByRole("button", { name: "Edit reading" }).first().click();
    const dialog = screen.getByRole("dialog");
    const unit = dialog.getByLabelText("Unit", { exact: true });
    await expect.element(unit).toHaveValue("");
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await unit.fill("mg/dL");
    await save.click();
    await expect.poll(() => fetches.calls("PUT", "/api/labs/l").length).toBe(1);
    expect(fetches.calls("PUT", "/api/labs/l")[0].body).toMatchObject({
      unit: "mg/dL",
    });
  });

  it("does not ask where the reading has one", async () => {
    api();
    const { screen } = await renderWithApp(
      <LabHistoryList
        readings={[{ ...reading, unit: "mmol/L", value: 5.4 }]}
        markerUnit="mmol/L"
      />,
    );
    await screen.getByRole("button", { name: "Edit reading" }).first().click();
    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByLabelText("Value")).toBeVisible();
    expect(dialog.getByLabelText("Unit", { exact: true }).query()).toBeNull();
  });
});
