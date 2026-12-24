import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The workouts page at phone width (domain page template): the activity
 * calendar renders a whole-week grid and pages back, "Seite anpassen" turns
 * it off and on again, and the goals editor on the sheet's second level
 * saves a goal it then reports as set.
 *
 * The three tests share one account, and two of them write to it: the
 * calendar switch is a stored preference and the goal is a stored value.
 * Run beside each other, one test's "off" is the other's missing calendar,
 * so the file runs its tests one after another.
 *
 * The file runs with reduced motion. On the CI runner's headless Chromium,
 * the first frame of this sheet's slide-in now and then never reaches the
 * screen: the page keeps answering, but stops drawing frames for good, so
 * any click into the sheet waits on a stability check that cannot finish
 * (about 1 in 200 openings on the runner, never locally). A plain anchor
 * for the link rows, prefetch off, touch off and a scale factor of 1 all
 * still stalled; with reduced motion it did not, in 2,400 openings. The
 * spec checks the stored preference, not the motion, which
 * `bottom-sheet.spec.ts` covers in WebKit.
 */
test.describe.configure({ mode: "serial" });

test.describe("workouts page", () => {
  test.use({
    storageState: STORAGE_STATE_PATH,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });

  // The calendar draws with workouts or steps and not without; the test
  // account has neither, so its presence answer says it has workouts.
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/insights/presence", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (body?.data) body.data.hasWorkouts = true;
      await route.fulfill({ response, json: body });
    });
  });

  test("draws the month and pages back", async ({ page }) => {
    await page.goto("/insights/workouts");
    const card = page.locator('[data-slot="activity-calendar"]');
    await expect(card).toBeVisible();
    const label = page.locator('[data-slot="activity-calendar-label"]');
    await expect(label).not.toHaveText("");

    const days = page.locator('[data-slot="activity-calendar-day"]');
    const monthCount = await days.count();
    if (monthCount > 0) expect(monthCount % 7).toBe(0);

    const before = await label.textContent();
    await page.locator('[data-slot="activity-calendar-previous"]').click();
    await expect(label).not.toHaveText(before ?? "");

    // No week switch any more: the month grid contains the week.
    await expect(
      page.locator('[data-slot="activity-calendar-period"]'),
    ).toHaveCount(0);
    // The phone header carries the wrench and no add button.
    await expect(page.locator('[data-slot="page-customize"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="workout-log-manual"]')).toBeHidden();

    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("turns the calendar off and on in Seite anpassen", async ({ page }) => {
    await page.goto("/insights/workouts");
    await expect(page.locator('[data-slot="activity-calendar"]')).toBeVisible();
    await page.locator('[data-slot="page-customize"]').click();
    // The sheet slides in; take the switch once the sheet stands open and
    // the switch reports its stored state, not while it is still arriving.
    await expect(
      page.locator('[data-slot="page-customize-sheet"][data-level="1"]'),
    ).toBeVisible();
    const toggle = page.locator('[data-slot="workouts-customize-calendar"]');
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.locator('[data-slot="activity-calendar"]')).toHaveCount(
      0,
    );
    await toggle.click();
    await expect(page.locator('[data-slot="activity-calendar"]')).toHaveCount(
      1,
    );
  });

  test("saves a goal on the sheet's second level", async ({ page }) => {
    await page.goto("/insights/workouts");
    await page.locator('[data-slot="page-customize"]').click();
    const goalsRow = page.locator(
      '[data-slot="activity-calendar-set-goals"] [data-slot="list-item-action"]',
    );
    await goalsRow.click();
    const field = page.locator(
      '[data-slot="activity-goals-form"] input[data-goal-key="stepsPerMonth"]',
    );
    await field.fill("150000");
    await page.locator('[data-slot="activity-goals-save"]').click();
    // Back on the first level, the row reports the goal.
    await expect(
      page.locator('[data-slot="page-customize-sheet"][data-level="1"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-slot="activity-calendar-set-goals"]'),
    ).toContainText("1");

    // Clear it again so the account is left as it was found.
    await goalsRow.click();
    await field.fill("");
    await page.locator('[data-slot="activity-goals-save"]').click();
    await expect(
      page.locator('[data-slot="page-customize-sheet"][data-level="1"]'),
    ).toBeVisible();
  });
});
