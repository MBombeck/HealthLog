import { expect, test } from "./setup/test";
import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The chart card, the same on every metric page.
 *
 * The record is the phone-sweep account `globalSetup` seeds (a week of
 * weight, blood pressure, pulse and glucose). On each page:
 *
 *   - the controls sit on the right of the card, in the title's row, 32 px
 *     high (from the `sm` breakpoint; on a phone they take the row below);
 *   - the legend, where the chart has one, is under the plot and its names
 *     are in the foreground colour, never the series colour;
 *   - the lines are drawn in the measurement's family colour, and none in a
 *     status colour.
 */

const PAGES: ReadonlyArray<{ path: string; strokes: string[] }> = [
  { path: "/insights/weight", strokes: ["var(--chart-1)"] },
  {
    path: "/insights/blood-pressure",
    strokes: ["var(--chart-3)", "var(--chart-1)"],
  },
  { path: "/insights/pulse", strokes: ["var(--chart-5)"] },
  { path: "/insights/blood-glucose", strokes: ["var(--chart-3)"] },
];

const STATUS = /var\(--(destructive|success|warning|info)\)/;

test.describe("chart card anatomy and family colour", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  for (const { path, strokes } of PAGES) {
    test(`${path}: controls right, legend below, family colour`, async ({
      page,
    }) => {
      await page.goto(path);
      const plot = page.locator(".recharts-wrapper").first();
      await expect(plot).toBeVisible();
      const card = plot.locator(
        'xpath=ancestor::*[.//*[@data-slot="chart-header-controls"]][1]',
      );
      const controls = card
        .locator('[data-slot="chart-header-controls"]')
        .first();
      await expect(controls).toBeVisible();

      const geometry = await card.evaluate((el) => {
        const box = (n: Element | null) => n?.getBoundingClientRect() ?? null;
        const controlsEl = el.querySelector(
          '[data-slot="chart-header-controls"]',
        );
        const legendEl = el.querySelector('[data-slot="chart-legend"]');
        const name = legendEl?.querySelector(
          '[data-slot="chart-legend-series"]',
        );
        return {
          card: box(el)!,
          controls: box(controlsEl)!,
          title: box(el.querySelector('h2, h3, [data-slot="card-title"]'))!,
          tab: box(
            controlsEl?.querySelector('[data-slot="chart-range-tab"]') ?? null,
          ),
          plot: box(el.querySelector(".recharts-wrapper"))!,
          legend: box(legendEl),
          legendColor: name ? getComputedStyle(name).color : null,
          foreground: getComputedStyle(document.body).color,
          strokes: [
            ...el.querySelectorAll(
              ".recharts-line-curve, .recharts-area-curve",
            ),
          ].map((p) => p.getAttribute("stroke") ?? ""),
        };
      });

      // Right edge of the card's content, whatever the padding.
      expect(geometry.card.right - geometry.controls.right).toBeLessThan(40);
      expect(geometry.controls.bottom).toBeLessThanOrEqual(geometry.plot.top);
      if ((page.viewportSize()?.width ?? 0) >= 640) {
        const centre = (r: DOMRect) => r.top + r.height / 2;
        expect(
          Math.abs(centre(geometry.controls) - centre(geometry.title)),
        ).toBeLessThan(12);
        expect(Math.round(geometry.tab!.height)).toBe(32);
      }

      if (geometry.legend) {
        expect(geometry.legend.top).toBeGreaterThanOrEqual(
          geometry.plot.bottom - 1,
        );
        expect(geometry.legendColor).toBe(geometry.foreground);
      }
      await expect(card.locator(".recharts-default-legend")).toHaveCount(0);

      for (const stroke of strokes) {
        expect(geometry.strokes).toContain(stroke);
      }
      expect(geometry.strokes.filter((s) => STATUS.test(s))).toEqual([]);
    });
  }
});
