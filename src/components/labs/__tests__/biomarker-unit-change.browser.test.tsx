import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { BiomarkerForm } from "../biomarker-form";
import type { BiomarkerDto } from "../types";

const MARKER: BiomarkerDto = {
  id: "bm-1",
  name: "Glucose",
  unit: "mg/dL",
  lowerBound: 70,
  upperBound: 99,
  panel: null,
  analyteKey: "fasting-glucose",
  hasContext: false,
  context: null,
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

let api: FetchStub;
let conversion: Record<string, unknown>;
const sent = () =>
  api.calls("PUT", "/api/biomarkers/bm-1").map((call) => call.body);

beforeEach(() => {
  api = stubFetch()
    .on("GET", "/api/biomarkers", {
      data: { biomarkers: [], customPanels: [] },
    })
    .on("PUT", "/api/biomarkers/bm-1", ({ body }) =>
      (body as { unitConversion?: object }).unitConversion
        ? { data: MARKER }
        : {
            status: 422,
            error: "locked",
            meta: {
              errorCode: "biomarkers.unit.locked",
              readingCount: 12,
              conversion,
            },
          },
    );
});
afterEach(async () => page.viewport(1280, 900));

describe("changing the unit of a marker with values (#1785)", () => {
  it("shows how many values change and one of them, then converts", async () => {
    conversion = {
      from: "mg/dL",
      factorNeeded: false,
      value: 100,
      converted: 5.5499439455661505,
    };
    const { screen } = await renderWithApp(<BiomarkerForm existing={MARKER} />);
    await screen.getByLabelText("Unit", { exact: true }).fill("mmol/L");
    await screen.getByRole("button", { name: "Save biomarker" }).click();

    const dialog = screen.getByRole("alertdialog");
    await expect
      .element(dialog.getByText(/All 12\sstored values/))
      .toBeVisible();
    await expect
      .element(dialog.getByText(/100\smg\/dL = 5\.55\smmol\/L/))
      .toBeVisible();
    await dialog.getByRole("button", { name: "Convert" }).click();
    await expect.poll(() => sent().length).toBe(2);
    // The range is not sent: 70 to 99 is in the old unit.
    expect(sent()).toEqual([
      { name: "Glucose", unit: "mmol/L" },
      {
        name: "Glucose",
        unit: "mmol/L",
        unitConversion: { from: "mg/dL" },
      },
    ]);
  });

  it("waits for the factor nothing knows, and shows what it does", async () => {
    await page.viewport(390, 844);
    conversion = {
      from: "mg/dL",
      factorNeeded: true,
      value: 100,
      converted: null,
    };
    const { screen } = await renderWithApp(<BiomarkerForm existing={MARKER} />);
    await screen.getByLabelText("Unit", { exact: true }).fill("drops");
    await screen.getByRole("button", { name: "Save biomarker" }).click();

    const dialog = screen.getByRole("alertdialog");
    const convert = dialog.getByRole("button", { name: "Convert" });
    await expect.element(convert).toBeDisabled();
    await dialog.getByLabelText("Factor").fill("0.37");
    await expect
      .element(dialog.getByText(/100\smg\/dL = 37\sdrops/))
      .toBeVisible();
    await convert.click();
    await expect.poll(() => sent().length).toBe(2);
    expect(sent()[1]).toMatchObject({
      unitConversion: { from: "mg/dL", factor: 0.37 },
    });
  });

  it("changes nothing on Cancel", async () => {
    conversion = {
      from: "mg/dL",
      factorNeeded: false,
      value: 100,
      converted: 5.55,
    };
    const { screen } = await renderWithApp(<BiomarkerForm existing={MARKER} />);
    await screen.getByLabelText("Unit", { exact: true }).fill("mmol/L");
    await screen.getByRole("button", { name: "Save biomarker" }).click();
    await screen
      .getByRole("alertdialog")
      .getByRole("button", { name: "Cancel" })
      .click();
    await expect
      .element(screen.getByRole("alertdialog"))
      .not.toBeInTheDocument();
    expect(sent()).toHaveLength(1);
  });
});
