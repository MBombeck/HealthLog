/**
 * Choosing "Custom range" in the export panel opens both dates filled with
 * the length that was selected, so the export stays one press away. Runs in a
 * real browser because the server render of the sibling test cannot change the
 * select.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { AuthUser } from "@/hooks/use-auth";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { HealthRecordExportPanel } from "../report-selection/selection-panel";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-05-09T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

const field = <E extends HTMLElement>(selector: string) =>
  document.querySelector<E>(selector);

it("opens a custom range with both dates and Generate enabled", async () => {
  stubFetch();
  await renderWithApp(<HealthRecordExportPanel />, {
    user: {
      reportSelection: {
        v: 2,
        leaves: ["WEIGHT"],
        format: "pdf",
        rangeDays: 30,
        includeCharts: false,
      } as AuthUser["reportSelection"],
    },
  });
  expect(field("#hr-range-start")).toBeNull();

  await page.elementLocator(field("#hr-range")!).selectOptions("custom");

  await expect
    .poll(() => field<HTMLInputElement>("#hr-range-start")?.value)
    .toBe("2026-04-10");
  expect(field<HTMLInputElement>("#hr-range-end")?.value).toBe("2026-05-09");
  expect(
    field<HTMLButtonElement>('[data-testid="health-record-generate"]')
      ?.disabled,
  ).toBe(false);
});
