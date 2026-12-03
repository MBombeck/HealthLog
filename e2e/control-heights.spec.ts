import { expect, test } from "./setup/test";

import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * Two control heights on a desktop (UI standards §12).
 *
 * At 1440 px with a mouse, every button, field and segment in the measured
 * regions is 32 px (the compact tier: a list row, a card header) or 36 px
 * (the standard tier: page actions, fields, footers). Nothing at 40 or 44.
 *
 * The regions are the ones the tiers were first applied to: the page
 * header's actions, a chart card's header controls (range and settings) and
 * every action pair in the page. The rest of the page still carries hand-set
 * heights and joins this check as it is swept; the source-side ratchet is
 * `src/__tests__/button-height-ratchet.test.ts`.
 *
 * Not measured: a `Hint` (`data-slot="hint"`), the "i" beside a title. Its
 * painted glyph is 16 px; the 44 px box is an invisible hit area.
 *
 * It cannot pass empty: every region must be found at least once across the
 * routes, and the run must measure a minimum number of controls.
 */
const ROUTES = ["/", "/insights/weight", "/medications", "/care"];
const REGIONS = [
  '[data-slot="page-header-row"]',
  '[data-slot="chart-header-controls"]',
  '[data-slot="action-pair-row"]',
];
const ALLOWED = [32, 36];
const MIN_CONTROLS = 12;

interface Control {
  where: string;
  region: string;
  label: string;
  height: number;
}

test.describe("desktop control heights", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test("buttons and fields in the measured regions are 32 or 36 px at 1440", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium-desktop",
      "a desktop measurement",
    );
    test.setTimeout(ROUTES.length * 30_000);
    await page.setViewportSize({ width: 1440, height: 900 });

    const all: Control[] = [];
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.locator("main")).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => {});
      await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0, {
        timeout: 30_000,
      });
      const controls: Control[] = await page.evaluate(
        ({ route, regions }) => {
          const out: Control[] = [];
          const seen = new Set<Element>();
          for (const region of regions) {
            for (const root of document.querySelectorAll(`main ${region}`)) {
              const controls = root.querySelectorAll(
                'button:not([role="switch"]):not([role="checkbox"]), input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), select, [role="combobox"]',
              );
              for (const el of controls) {
                if (seen.has(el) || el.matches('[data-slot="hint"]')) continue;
                seen.add(el);
                const r = el.getBoundingClientRect();
                const style = getComputedStyle(el);
                if (r.width < 2 || r.height < 2) continue;
                if (style.visibility === "hidden") continue;
                out.push({
                  where: route,
                  region,
                  label: (
                    el.getAttribute("aria-label") ||
                    (el as HTMLElement).innerText ||
                    el.getAttribute("data-slot") ||
                    el.tagName
                  )
                    .trim()
                    .slice(0, 40),
                  height: Math.round(r.height * 10) / 10,
                });
              }
            }
          }
          return out;
        },
        { route, regions: REGIONS },
      );
      all.push(...controls);
    }

    for (const region of REGIONS) {
      expect(
        all.some((c) => c.region === region),
        `no control measured in ${region} on any route`,
      ).toBe(true);
    }
    expect(
      all.length,
      `only ${all.length} controls measured`,
    ).toBeGreaterThanOrEqual(MIN_CONTROLS);
    const off = all
      .filter((c) => !ALLOWED.some((h) => Math.abs(c.height - h) <= 0.5))
      .map((c) => `${c.where} ${c.region} "${c.label}": ${c.height} px`);
    expect(off).toEqual([]);
  });
});
