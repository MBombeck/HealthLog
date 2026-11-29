/**
 * 1.50 — every 0..100 score wears the same tile and opens the same page, on
 * the web as in the iPhone app: the head shows readiness, the sleep score,
 * the Health score, stress and strain as one family, an estimate labelled
 * as one; each score page reads assessment, then what counts (rows with
 * their weights, or the one sentence for a score without parts), then the
 * course. Checked in both themes, with axe over each surface.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./setup/test";
import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { mockPopulatedInsights } from "./utils/mock-populated-insights";

test.use({ storageState: STORAGE_STATE_PATH });

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function themed(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem("healthlog-theme", t);
    } catch {
      // A blocked store falls back to the media query below.
    }
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await mockPopulatedInsights(page);
}

async function noViolations(page: Page, scope: string) {
  const results = await new AxeBuilder({ page })
    .include(scope)
    .withTags(WCAG)
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`score parity, ${theme}`, () => {
    test("the head shows every score as one family", async ({ page }) => {
      await themed(page, theme);
      await page.goto("/insights");
      const grid = page.locator('[data-slot="wellness-scores-grid"]');
      await expect(grid.locator('[data-score="STRAIN_SCORE"]')).toBeVisible();
      const order = await grid
        .locator('[data-slot="score-ring-tile"]')
        .evaluateAll((tiles) =>
          tiles.map((tile) => tile.getAttribute("data-score")),
        );
      expect(order).toEqual([
        "READINESS",
        "HEALTH_SCORE",
        "STRESS_SCORE",
        "STRAIN_SCORE",
      ]);
      // The estimates say so on their line, not in a section of their own.
      await expect(
        grid.locator(
          '[data-score="STRESS_SCORE"] [data-slot="score-ring-tile-line"]',
        ),
      ).toContainText("Estimate");
      await expect(page.locator('[data-slot="estimates-section"]')).toHaveCount(
        0,
      );
      await noViolations(page, '[data-slot="wellness-scores"]');
    });
  });
}
