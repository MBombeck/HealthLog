/**
 * Editing a custom metric and one of its values: the value sheet closes once
 * the save went through, and a target that is not a number is refused rather
 * than dropped.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { CustomMetricForm } from "../custom-metric-form";
import { CustomMetricHistoryList } from "../custom-metric-history-list";
import type { CustomMetricDto, CustomMetricEntryDto } from "../types";

const AT = "2026-09-15T10:00:00.000Z";
const METRIC: CustomMetricDto = {
  id: "cm-1",
  name: "Grip",
  unit: "kg",
  targetLow: 40.5,
  targetHigh: 60,
  decimals: 1,
  description: null,
  correlationEnabled: false,
  createdAt: AT,
  updatedAt: AT,
};
const ENTRY: CustomMetricEntryDto = {
  id: "e-1",
  customMetricId: "cm-1",
  value: 42.5,
  unit: "kg",
  measuredAt: AT,
  note: null,
  createdAt: AT,
};

let api: FetchStub;
beforeEach(() => {
  api = stubFetch()
    .on("PATCH", "/api/custom-metrics/cm-1", { data: METRIC })
    .on("PATCH", "/api/custom-metrics/cm-1/entries/e-1", { data: ENTRY });
});

describe("a custom metric's value", () => {
  it("closes the sheet after a successful save", async () => {
    const { screen } = await renderWithApp(
      <CustomMetricHistoryList
        customMetricId="cm-1"
        entries={[ENTRY]}
        unit="kg"
        decimals={1}
      />,
      { locale: "de" },
    );
    await screen.getByRole("button", { name: /bearbeiten/i }).click();
    const value = screen.getByRole("dialog").getByRole("textbox").first();
    await expect.element(value).toHaveValue("42,5");
    await value.fill("43,5");
    await screen.getByRole("button", { name: "Speichern" }).click();
    await expect
      .poll(() => api.calls("PATCH", "/api/custom-metrics/cm-1/entries/e-1"))
      .toHaveLength(1);
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the number when only the note of a whole metric changes", async () => {
    const { screen } = await renderWithApp(
      <CustomMetricHistoryList
        customMetricId="cm-1"
        entries={[{ ...ENTRY, value: 1.234 }]}
        unit="kg"
        decimals={0}
      />,
      { locale: "de" },
    );
    await screen.getByRole("button", { name: /bearbeiten/i }).click();
    const fields = screen.getByRole("dialog").getByRole("textbox");
    await expect.element(fields.first()).toHaveValue("1,234");
    await fields.last().fill("Pause");
    await screen.getByRole("button", { name: "Speichern" }).click();
    await expect
      .poll(() =>
        api
          .calls("PATCH", "/api/custom-metrics/cm-1/entries/e-1")
          .map((call) => call.body),
      )
      .toEqual([expect.objectContaining({ value: 1.234, note: "Pause" })]);
  });
});

describe("<CustomMetricForm>", () => {
  async function edit() {
    const { screen } = await renderWithApp(
      <CustomMetricForm existing={METRIC} />,
      { locale: "en" },
    );
    const low = screen.container.querySelector<HTMLInputElement>(
      'input[inputmode="decimal"]',
    )!;
    expect(low.value).toBe("40.5");
    return { screen, low };
  }

  it("refuses a target that is not a number", async () => {
    const { screen, low } = await edit();
    await userEvent.fill(low, "40 kg");
    await screen.getByRole("button", { name: "Save" }).click();
    await expect
      .element(screen.getByText("Please enter a valid value."))
      .toBeVisible();
    expect(api.calls("PATCH", "/api/custom-metrics/cm-1")).toEqual([]);
  });
});
