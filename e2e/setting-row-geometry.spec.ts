import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * Settings rows line up.
 *
 * On the settings pages built from `SettingRows`, every card of rows is
 * measured at 390 and 1440 px:
 *
 * - a row without a meta line is 56 px high, in every card of the page; only
 *   on a phone may one be taller, when its chosen value takes a second line,
 * - rows with a meta line agree with each other inside their card,
 * - every switch of a card ends on the same vertical line.
 *
 * The measure points are attributes the blocks set on themselves
 * (`data-slot="setting-rows"` on the container, `data-setting-row` and
 * `data-row-type` on the row), so no call site can move them.
 *
 * It cannot pass empty: each route must measure at least two rows.
 */
const ROUTES = [
  "/settings/notifications",
  "/settings/score",
  "/settings/thresholds",
  "/settings/anamnesis",
];
const WIDTHS = [
  { width: 390, height: 844, project: "chromium-mobile" },
  { width: 1440, height: 900, project: "chromium-desktop" },
];
const ROW_HEIGHT = 56;
const TOLERANCE = 1;

interface RowMetrics {
  card: number;
  type: string;
  height: number;
  /** The label and the chosen value, to name the row in a failure. */
  name: string;
  /** The chosen value takes more than one line. */
  wraps: boolean;
  /** Distance from the switch's right edge to the container's, if any. */
  switchGap: number | null;
}

const spread = (values: number[]) =>
  values.length < 2 ? 0 : Math.max(...values) - Math.min(...values);

test.describe("settings rows line up", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  for (const viewport of WIDTHS) {
    test(`at ${viewport.width} px`, async ({ page }, testInfo) => {
      test.skip(
        testInfo.project.name !== viewport.project,
        `measured in ${viewport.project}`,
      );
      test.setTimeout(ROUTES.length * 30_000);
      if (viewport.project === "chromium-desktop") {
        await page.setViewportSize(viewport);
      }
      const failures: string[] = [];
      for (const route of ROUTES) {
        await page.goto(route);
        await expect(page.locator("main")).toBeVisible();
        await page.waitForLoadState("networkidle").catch(() => {});
        await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0, {
          timeout: 30_000,
        });
        const rows: RowMetrics[] = await page.evaluate(() => {
          const out: RowMetrics[] = [];
          document
            .querySelectorAll('main [data-slot="setting-rows"]')
            .forEach((container, card) => {
              const frame = container.getBoundingClientRect();
              if (frame.width < 2 || frame.height < 2) return;
              container
                .querySelectorAll("[data-setting-row]")
                .forEach((row) => {
                  const box = row.getBoundingClientRect();
                  if (box.height < 2) return;
                  const sw = row.querySelector('[role="switch"]');
                  const choice = row.querySelector<HTMLElement>(
                    'select, [data-slot="select-trigger"]',
                  );
                  out.push({
                    card,
                    type: row.getAttribute("data-row-type") ?? "single",
                    height: box.height,
                    name: (row.textContent ?? "").trim().slice(0, 60),
                    // One line of a choice is 36 px.
                    wraps: (choice?.getBoundingClientRect().height ?? 0) > 37,
                    switchGap: sw
                      ? frame.right - sw.getBoundingClientRect().right
                      : null,
                  });
                });
            });
          return out;
        });
        expect(
          rows.length,
          `${route}: only ${rows.length} settings rows measured`,
        ).toBeGreaterThanOrEqual(2);

        for (const row of rows.filter((r) => r.type === "single")) {
          const grows =
            viewport.width < 1024 && row.wraps && row.height > ROW_HEIGHT;
          if (!grows && Math.abs(row.height - ROW_HEIGHT) > TOLERANCE) {
            failures.push(
              `${route} card ${row.card} "${row.name}": a single row is ${row.height.toFixed(1)} px, not ${ROW_HEIGHT}`,
            );
          }
        }
        for (const card of new Set(rows.map((r) => r.card))) {
          const own = rows.filter((r) => r.card === card);
          // A meta line may wrap on a phone, so meta rows are compared at
          // the wide width only.
          if (viewport.width >= 1024) {
            const meta = own
              .filter((r) => r.type === "meta")
              .map((r) => r.height);
            if (spread(meta) > TOLERANCE) {
              failures.push(
                `${route} card ${card}: meta rows differ by ${spread(meta).toFixed(1)} px`,
              );
            }
          }
          const gaps = own
            .map((r) => r.switchGap)
            .filter((v): v is number => v !== null);
          if (spread(gaps) > TOLERANCE) {
            failures.push(
              `${route} card ${card}: switch edges differ by ${spread(gaps).toFixed(1)} px`,
            );
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }
});
