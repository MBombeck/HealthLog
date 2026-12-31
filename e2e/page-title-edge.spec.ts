import { expect, test } from "./setup/test";

import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * A page title starts where the page starts, and its (i) follows its last
 * word (ui-standards.md, section 8).
 *
 * The insights sub-pages once inset their title by a card's padding, so it
 * sat 16 px right of the card under it, and a title that filled its line
 * pushed the (i) onto a line of its own. Both are geometry, so both are
 * measured, on a phone and on the narrowest one, where long titles wrap.
 */
const PAGES = [
  "/insights/relations",
  "/insights/weight",
  "/insights/blood-pressure",
  "/insights/resting-pulse",
  "/insights/workouts",
  "/insights/mood",
];

test.describe("page title geometry", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-mobile", "mobile-only spec");
  });

  for (const path of PAGES) {
    for (const width of [390, 320]) {
      test(`${path} at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(path);
        const title = page.locator("main h1");
        await expect(title).toBeVisible();
        // The loaded glyph, not the placeholder that holds its room.
        await expect(
          page.locator(
            'main [data-slot="page-header-title"] button[data-slot="hint"]',
          ),
        ).toBeVisible();
        await page.evaluate(() => document.fonts.ready);

        const measured = await page.evaluate(() => {
          const main = document.querySelector("main")!;
          const heading = main.querySelector("h1")!;
          const range = document.createRange();
          range.selectNodeContents(heading);
          const lines = [...range.getClientRects()];
          const last = lines[lines.length - 1];
          const glyph = main
            .querySelector(
              '[data-slot="page-header-title"] [data-slot="hint"]',
            )!
            .querySelector("svg")!
            .getBoundingClientRect();
          const row = main
            .querySelector('[data-slot="page-header-row"]')!
            .closest('[data-slot="insights-subpage"], [data-slot$="-page"]')!
            .getBoundingClientRect();
          return {
            titleLeft: lines[0].left,
            pageLeft: row.left,
            lineTop: last.top,
            lineBottom: last.bottom,
            lineRight: last.right,
            glyphLeft: glyph.left,
            glyphRight: glyph.right,
            glyphMiddle: glyph.top + glyph.height / 2,
            viewport: window.innerWidth,
          };
        });
        const at = JSON.stringify(measured);
        expect(
          Math.abs(measured.titleLeft - measured.pageLeft),
          `the title leaves the page's edge: ${at}`,
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(
            measured.glyphMiddle - (measured.lineTop + measured.lineBottom) / 2,
          ),
          `the (i) is not level with the title's last line: ${at}`,
        ).toBeLessThanOrEqual(3);
        const gap = measured.glyphLeft - measured.lineRight;
        expect(gap, `the (i) overlaps the title: ${at}`).toBeGreaterThan(4);
        expect(gap, `the (i) stands away from the title: ${at}`).toBeLessThan(
          24,
        );
        expect(measured.glyphRight, at).toBeLessThanOrEqual(measured.viewport);
      });
    }
  }
});
