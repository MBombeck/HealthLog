import type { APIRequestContext, Page } from "@playwright/test";

import { expect, test } from "./setup/test";

import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";
import { MOBILE_ROUTES_ANALYTE } from "./setup/mobile-routes-fixture";

/**
 * The date in "Edit reading" is readable.
 *
 * The dialog put the value and the draw date side by side from `sm:` up, and
 * `DateTimeField` puts its date and time side by side again inside that half,
 * so the date input was squeezed to a sliver beside the time and could only
 * be set through the calendar. The add form had the same fault and was moved
 * to one column earlier; the edit dialog was not.
 *
 * At a phone and a desktop width, the date's text input must show its whole
 * value (no horizontal overflow inside the input) and lie inside the dialog.
 * The field is then put in a 240 px cell, the width of a dialog's half
 * column, where it must wrap the time under the date rather than squeeze it.
 */

async function valuesPath(api: APIRequestContext): Promise<string> {
  const res = await api.get("/api/labs?limit=50");
  expect(res.ok()).toBe(true);
  const { data } = (await res.json()) as {
    data: {
      results: Array<{ biomarkerId: string | null; analyte: string }>;
    };
  };
  const id = data.results.find(
    (row) => row.analyte === MOBILE_ROUTES_ANALYTE && row.biomarkerId,
  )?.biomarkerId;
  if (!id) throw new Error("the fixture holds no linked lab reading");
  return `/labs/${id}/values`;
}

async function openEdit(page: Page) {
  await page.goto(await valuesPath(page.request), {
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("button", { name: "Edit reading" })
    .filter({ visible: true })
    .first()
    .click();
  const field = page.locator(
    '[data-slot="date-time-field"]:has(#lab-edit-takenAt)',
  );
  await expect(field).toBeVisible();
  return field;
}

test.describe("lab reading edit dialog", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  for (const width of [390, 1440]) {
    test(`the draw date is fully visible at ${width} px`, async ({
      page,
    }, testInfo) => {
      test.skip(
        testInfo.project.name !== "chromium-desktop",
        "both widths are set here",
      );
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const field = await openEdit(page);

      const dateInput = field
        .locator('[data-slot="date-field"] input[type="text"]')
        .first();
      await expect(dateInput).not.toHaveValue("");
      const timeInput = field
        .locator('[data-slot="time-field"] input[type="text"]')
        .first();
      await expect(timeInput).not.toHaveValue("");
      // The time shows its whole value too, a 12-hour "09:00 AM" included.
      const time = await timeInput.evaluate((el) => ({
        scroll: (el as HTMLInputElement).scrollWidth,
        client: (el as HTMLInputElement).clientWidth,
      }));
      expect(time.client).toBeGreaterThan(0);
      expect(
        time.scroll,
        "the time text overflows its input",
      ).toBeLessThanOrEqual(time.client);

      const m = await dateInput.evaluate((el) => {
        const input = el as HTMLInputElement;
        const box = input.getBoundingClientRect();
        const dialog = input.closest('[role="dialog"]')!;
        const frame = dialog.getBoundingClientRect();
        return {
          scroll: input.scrollWidth,
          client: input.clientWidth,
          left: box.left,
          right: box.right,
          frameLeft: frame.left,
          frameRight: frame.right,
        };
      });
      expect(m.client, "the date input has room").toBeGreaterThan(0);
      expect(m.scroll, "the date text overflows its input").toBeLessThanOrEqual(
        m.client,
      );
      expect(m.left).toBeGreaterThanOrEqual(m.frameLeft);
      expect(m.right).toBeLessThanOrEqual(m.frameRight);

      // The field itself, in a host cell too narrow for date and time side
      // by side, as a half column of a dialog is: the time wraps under the
      // date, and the date still shows its whole value.
      await field.evaluate((el) => {
        (el.parentElement as HTMLElement).style.width = "240px";
      });
      const narrow = await dateInput.evaluate((el) => ({
        scroll: (el as HTMLInputElement).scrollWidth,
        client: (el as HTMLInputElement).clientWidth,
      }));
      expect(narrow.client).toBeGreaterThan(0);
      expect(
        narrow.scroll,
        "the date text overflows its input in a narrow cell",
      ).toBeLessThanOrEqual(narrow.client);
    });
  }
});
