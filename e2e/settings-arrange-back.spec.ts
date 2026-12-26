/**
 * The Back button asks before it drops an order that was not saved.
 *
 * The question depends on `src/instrumentation-client.ts` running before the
 * router adds its own `popstate` listener, which only a real page load shows:
 * the browser tests install the guards themselves. Nothing is saved here, so
 * both projects can run it on the shared account.
 */
import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";

const HUB = "/settings/layout";
const EDITOR = "/settings/layout/insights";

test.describe("Settings: Back with an order that is not saved", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("asks, stays on Escape and leaves on Discard", async ({ page }) => {
    await page.goto(HUB);
    // A client-side step, so Back is a `popstate` and not a page load.
    await page.locator(`a[href="${EDITOR}"]:visible`).first().click();
    await page.waitForURL(`**${EDITOR}`);

    const moveDown = page
      .locator(
        '[data-slot="insights-pill-order-section"] [data-slot="arrange-down"]:enabled',
      )
      .first();
    await moveDown.click();
    const save = page
      .locator(
        '[data-slot="insights-pill-order-section"] [data-arrange-actions]',
      )
      .getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeVisible();

    const question = page.getByRole("alertdialog");
    // Not `page.goBack()`: it waits for a navigation the guard takes back.
    await page.evaluate(() => window.history.back());
    await expect(question).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${EDITOR}$`));
    await expect(save).toBeVisible();

    await page.evaluate(() => window.history.back());
    await expect(question).toBeVisible();
    await question
      .getByRole("button", { name: "Discard", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${HUB}$`));
    await expect(question).toHaveCount(0);
  });
});
