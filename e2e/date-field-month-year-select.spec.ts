import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The calendar's month and year selects take a pointer.
 *
 * A date field with an older range (the date of birth here) shows a month
 * and a year select in the calendar's caption. The calendar's previous / next
 * row is laid over that caption, absolutely positioned and the full width of
 * the calendar, so for a pointer it sat on top of both selects: typing a date
 * worked, clicking a select did nothing.
 *
 * The check asks the browser what a pointer would hit at the centre of each
 * select (`elementFromPoint`) and then picks a month with a real click, whose
 * hit test fails when anything else receives the event. It runs with the
 * field scrolled to just under the sticky header, so the popover opens close
 * to the top edge of the page.
 */

async function hitTarget(page: Page, el: Locator): Promise<string | null> {
  const box = await el.boundingBox();
  expect(box).not.toBeNull();
  const { x, y, width, height } = box!;
  return page.evaluate(
    ([px, py]) => {
      const hit = document.elementFromPoint(px, py);
      if (!hit) return null;
      return (
        hit.closest("select")?.getAttribute("aria-label") ??
        hit.getAttribute("data-slot") ??
        hit.tagName.toLowerCase()
      );
    },
    [x + width / 2, y + height / 2] as const,
  );
}

test.describe("date field month and year selects", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("the month and year selects are the topmost element and change the month", async ({
    page,
  }) => {
    await page.goto("/settings/account");
    const field = page.locator('[data-slot="date-field"]:has(#dob)');
    await expect(field).toBeVisible({ timeout: 30_000 });

    // Put the field just under the sticky header, so the popover opens at
    // the top of the viewport.
    await field.evaluate((el) =>
      el.scrollIntoView({ block: "start", behavior: "instant" }),
    );
    await page.mouse.wheel(0, -80);

    await field.getByRole("button", { name: "Open date picker" }).click();

    const calendar = page.locator('[data-slot="calendar"]');
    await expect(calendar).toBeVisible();

    const month = calendar.getByRole("combobox", { name: "Choose month" });
    const year = calendar.getByRole("combobox", { name: "Choose year" });
    await expect(month).toBeVisible();
    await expect(year).toBeVisible();

    expect(await hitTarget(page, month)).toBe("Choose month");
    expect(await hitTarget(page, year)).toBe("Choose year");

    const grid = calendar.getByRole("grid");
    const before = await grid.getAttribute("aria-label");
    const current = await month.inputValue();
    const next = current === "0" ? "1" : "0";

    // A real click first: Playwright refuses it when another element would
    // receive the pointer event at that point.
    await month.click({ timeout: 5_000 });
    await month.selectOption(next);

    await expect(month).toHaveValue(next);
    await expect(grid).not.toHaveAttribute("aria-label", before ?? "");

    await year.click({ timeout: 5_000 });

    // The arrows on the same row still take the pointer.
    const afterSelect = await grid.getAttribute("aria-label");
    await calendar.locator(".rdp-button_next").click({ timeout: 5_000 });
    await expect(grid).not.toHaveAttribute("aria-label", afterSelect ?? "");
  });
});
