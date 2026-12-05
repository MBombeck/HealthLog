import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { mockPopulatedInsights } from "./utils/mock-populated-insights";
import {
  expectNoHorizontalOverflow,
  settleForOverflowMeasurement,
} from "./utils/horizontal-overflow";

/**
 * The Health score ring at the head of the overview, at 360 px, the
 * narrowest common Android width and one this overview has scrolled sideways
 * at before. (The score's own page is measured in `score-page.spec.ts`.)
 *
 * Measuring only `document.scrollWidth` when `AuthShell` scrolls inside
 * `<main>`, or measuring an empty page, proves nothing; the shared helper
 * closes the first, and the tile is asserted on screen before any width is
 * read. Assertions are on `data-slot` attributes, never on rendered text.
 */

test.describe("the Health score ring at phone width", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-mobile", "mobile-only spec");
  });

  test("leaves a withheld pillar off the overview's Health score ring", async ({
    page,
  }) => {
    await mockPopulatedInsights(page, { everyState: true });
    await page.setViewportSize({ width: 360, height: 851 });
    await page.goto("/insights", { waitUntil: "domcontentloaded" });

    const tile = page.locator(
      '[data-slot="score-ring-tile"][data-score="HEALTH_SCORE"]',
    );
    await expect(tile).toBeVisible();
    await expect(tile).toHaveAttribute("href", "/insights/scores/health");
    // Ring and name only: nothing under the ring, and never the withheld
    // pillar.
    await expect(
      tile.locator('[data-slot="score-ring-tile-line"]'),
    ).toHaveCount(0);
    await expect(tile).not.toContainText(/check-in|safety/i);
    await settleForOverflowMeasurement(page);
    await expectNoHorizontalOverflow(page, "/insights score rings @360px");
  });
});
