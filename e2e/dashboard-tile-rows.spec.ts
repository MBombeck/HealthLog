import type { Page } from "@playwright/test";

import { expect, test } from "./setup/test";

import { applyDefaultTiles } from "@/lib/dashboard/default-tiles";
import { orderStripWidgets } from "@/lib/dashboard/tile-priority";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import {
  POPULATED_SUMMARIES,
  buildMockSnapshot,
} from "./utils/mock-dashboard-snapshot";

/**
 * The tile strip shows every tile the layout serves, in rows by count: six
 * in one row on a wide screen, three rows of two on a phone. There is no
 * "All values" switch.
 */
test.describe("dashboard tile strip, even rows", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  const flat = POPULATED_SUMMARIES.WEIGHT;
  const summaries = {
    ...POPULATED_SUMMARIES,
    BODY_FAT: { ...flat, latest: 18, avg7: 18, avg30: 18 },
    SLEEP_DURATION: { ...flat, latest: 420, avg7: 430, avg30: 425 },
    ACTIVITY_STEPS: { ...flat, latest: 8000, avg7: 7900, avg30: 7800 },
    OXYGEN_SATURATION: { ...flat, latest: 97, avg7: 97, avg30: 97 },
    RESPIRATORY_RATE: { ...flat, latest: 15, avg7: 15, avg30: 15 },
  };
  const SIX = ["bp", "pulse", "sleep", "steps", "weight", "oxygenSaturation"];

  async function serve(page: Page, tiles: string[]) {
    const base = buildMockSnapshot({ summaries });
    const layout = applyDefaultTiles(base.layout, tiles);
    const snapshot = {
      ...base,
      layout,
      tiles: {
        ...base.tiles,
        defaultTiles: tiles,
        attention: { steps: "change" as const },
        order: orderStripWidgets(layout),
      },
    };
    await page.route(/\/api\/dashboard\/snapshot(\?|$)/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: snapshot, error: null }),
      }),
    );
  }

  async function rows(page: Page) {
    const strip = page.locator('[data-slot="dashboard-tile-strip"]');
    await expect(strip).toBeVisible({ timeout: 15_000 });
    const tiles = strip.locator("[data-tile-id]:visible");
    const tops = await tiles.evaluateAll((els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().top)),
    );
    const perRow = new Map<number, number>();
    for (const top of tops) perRow.set(top, (perRow.get(top) ?? 0) + 1);
    return { strip, count: tops.length, perRow: [...perRow.values()] };
  }

  for (const [width, perRow] of [
    [1440, [6]],
    [390, [2, 2, 2]],
  ] as const) {
    test(`six tiles at ${width} px sit in rows of ${perRow[0]}`, async ({
      page,
    }) => {
      await serve(page, SIX);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const { strip, count, perRow: got } = await rows(page);
      expect(count).toBe(6);
      expect(got).toEqual(perRow);
      // The saved order alone: a tile with something to say does not move up.
      await expect(strip.locator("[data-tile-id]").first()).toHaveAttribute(
        "data-tile-id",
        "weight",
      );
      // Blood pressure is one tile, systolic over diastolic.
      await expect(strip.locator('[data-tile-id="bp"]')).toHaveCount(1);
      await expect(
        page.locator('[data-slot="dashboard-tiles-toggle"]'),
      ).toHaveCount(0);
    });
  }

  test("where six do not fit, they split three and three", async ({ page }) => {
    await serve(page, SIX);
    await page.setViewportSize({ width: 820, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const { perRow } = await rows(page);
    expect(perRow).toEqual([3, 3]);
  });

  test("four tiles take one row on a wide screen, two by two on a phone", async ({
    page,
  }) => {
    await serve(page, SIX.slice(0, 4));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    expect((await rows(page)).perRow).toEqual([4]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await rows(page)).perRow).toEqual([2, 2]);
  });

  test("five tiles all show: one row on a wide screen, a half row on a phone", async ({
    page,
  }) => {
    // A metric is never hidden to even a row.
    await serve(page, SIX.slice(0, 5));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });
    expect((await rows(page)).perRow).toEqual([5]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await rows(page)).perRow).toEqual([2, 2, 1]);
  });
});
