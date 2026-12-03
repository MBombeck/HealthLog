import { expect, test } from "./setup/test";

import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * Two control heights on a desktop (UI standards §12).
 *
 * At 1440 px with a mouse, every button, field, segment and tab in the main
 * column of the dense pages is 32 px (the compact tier: a list row, a card
 * header) or 36 px (the standard tier: page actions, fields, filter rows,
 * footers). Nothing at 40 or 44. The source-side guard is
 * `src/__tests__/button-height-ratchet.test.ts`.
 *
 * Measured: a `Button` (anything carrying `data-size`), a text field, a
 * select, a combobox, a segment, a tab, a filter pill.
 *
 * Not measured, each for a stated reason:
 *   - a `Hint` (`data-slot="hint"`): its painted glyph is 16 px, the 44 px
 *     box is an invisible hit area;
 *   - the `xs`, `lg` and `icon-xs` button sizes and a `link` button: inline
 *     text actions and the sign-in buttons, outside the two tiers;
 *   - a button that sets `h-auto`: a text-like action that wraps;
 *   - the text input inside a `DateField` or `TimeField`: the field's frame
 *     is the control, the input fills it;
 *   - a raw `<button>` without `data-size`: a row or a disclosure, whose
 *     height is its content's.
 *
 * It cannot pass empty: every region below must be found at least once
 * across the routes, and the run must measure a minimum number of controls.
 */
const ROUTES = [
  "/",
  "/insights/weight",
  "/measurements",
  "/medications",
  "/care",
  "/labs",
  "/documents",
  "/timeline",
  "/settings/account",
  "/settings/notifications",
];
const REGIONS = [
  '[data-slot="page-header-row"]',
  '[data-slot="chart-header-controls"]',
  '[data-slot="action-pair-row"]',
];
const ALLOWED = [32, 36];
const MIN_CONTROLS = 40;

interface Control {
  where: string;
  region: string;
  label: string;
  height: number;
}

test.describe("desktop control heights", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test("buttons and fields in the main column are 32 or 36 px at 1440", async ({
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
          const main = document.querySelector("main");
          if (!main) return out;
          const found = main.querySelectorAll(
            '[data-size][data-variant], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]), select, [role="combobox"], [role="radio"], [role="tab"], [data-slot="filter-bar-pill"]',
          );
          for (const el of found) {
            if (el.matches('[data-slot="hint"], [role="switch"]')) continue;
            if (el.closest('[data-slot="hint"]')) continue;
            const size = el.getAttribute("data-size");
            if (size === "xs" || size === "lg" || size === "icon-xs") continue;
            if (el.getAttribute("data-variant") === "link") continue;
            if (el.classList.contains("h-auto")) continue;
            if (
              el.tagName === "INPUT" &&
              el.closest('[data-slot="date-field"], [data-slot="time-field"]')
            )
              continue;
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            if (r.width < 2 || r.height < 2) continue;
            if (style.visibility === "hidden") continue;
            const region =
              regions.find((selector) => el.closest(selector)) ?? "main";
            out.push({
              where: route,
              region,
              label: (
                el.getAttribute("aria-label") ||
                (el as HTMLElement).innerText ||
                el.getAttribute("placeholder") ||
                el.getAttribute("data-slot") ||
                el.tagName
              )
                .trim()
                .slice(0, 40),
              height: Math.round(r.height * 10) / 10,
            });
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
