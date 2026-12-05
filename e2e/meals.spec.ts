import type { APIRequestContext, Page, TestInfo } from "@playwright/test";

import { expect, test } from "./setup/test";
import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * Meals (#1116): what a food tracker logged, shown where the day is.
 *
 * The record is the phone-sweep account (nutrients and glucose on). Each
 * journey posts its meals through `POST /api/nutrition/meals/batch` as the
 * phone would, and deletes them again afterwards, so the sweep's own pages
 * stay as they were.
 *
 *   - the day view lists a meal at its time, with energy and protein on one
 *     line, and the row opens the meal on the nutrients page;
 *   - the nutrients page lists the meals per day under the totals; a meal
 *     opens to its nutrients and the after-meal view, whose window switches;
 *   - a meal without a name reads as its meal type.
 *
 * Stable data attributes only: `day-event[data-kind="meal"]`,
 * `nutrients-meals`, `nutrients-meal-row`, `meal-sheet`, `meal-nutrients`,
 * `meal-after`, `meal-after-window-<h>` and `meal-after-heart-rate`.
 */

const RUN = `e2e-meal-${Date.now()}`;

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
  const dir = process.env.MEAL_SHOTS_DIR;
  if (!dir) return;
  // The review pair: the phone in light, the desktop in dark.
  const scheme = testInfo.project.name === "chromium-mobile" ? "light" : "dark";
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark")
    await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((s) => {
    document.documentElement.classList.toggle("dark", s === "dark");
  }, scheme);
  await page.screenshot({
    path: `${dir}/${name}-${testInfo.project.name}-${scheme}.png`,
  });
}

/** `minutes` ago, to the minute, so the meal is in the past and in the list. */
function minutesAgo(minutes: number): Date {
  const d = new Date(Date.now() - minutes * 60_000);
  d.setSeconds(0, 0);
  return d;
}

/**
 * The calendar day the app files `d` under: the account's zone, which is
 * Europe/Berlin like the browser (`playwright.config.ts`). The runner's own
 * zone is UTC in CI, so its `getDate()` names the previous day for a meal
 * between midnight and 01:00 (02:00 in summer) Berlin time.
 */
function userDayKey(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

async function postMeals(
  request: APIRequestContext,
  baseURL: string,
  body: Record<string, unknown>,
) {
  const res = await request.post("/api/nutrition/meals/batch", {
    data: body,
    headers: { origin: baseURL },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).data as {
    meals: Array<{ status: string; id?: string }>;
  };
}

test.describe("meals", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  let ids: string[] = [];
  // Every test of both projects shares the account and may run side by
  // side; each finds its own meal by this name.
  let lunchName = "";
  const lunchAt = minutesAgo(40);
  const snackAt = minutesAgo(70);

  test.beforeEach(async ({ page, context }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await context.addCookies([
      { name: "healthlog-locale", value: "en", url: baseURL },
    ]);
    const ext = `${RUN}-${testInfo.project.name}-${testInfo.title.length}`;
    ids = [`${ext}-a`, `${ext}-b`];
    lunchName = `Lentil soup ${testInfo.testId.slice(-8)}`;
    const result = await postMeals(page.request, baseURL, {
      meals: [
        {
          externalId: ids[0],
          occurredAt: lunchAt.toISOString(),
          name: lunchName,
          mealType: "lunch",
          nutrients: {
            energy: { amount: 520, unit: "kcal" },
            protein: { amount: 32.5, unit: "g" },
            carbohydrates: { amount: 41, unit: "g" },
            sodium: { amount: 870, unit: "mg" },
          },
        },
        {
          externalId: ids[1],
          occurredAt: snackAt.toISOString(),
          mealType: "snack",
          nutrients: { energy: { amount: 180, unit: "kcal" } },
        },
      ],
    });
    expect(result.meals.map((m) => m.status)).toEqual(
      expect.arrayContaining(["inserted"]),
    );
  });

  test.afterEach(async ({ page }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await postMeals(page.request, baseURL, { deletes: ids });
  });

  test("the day lists each meal at its time with energy and protein", async ({
    page,
  }, testInfo) => {
    test.skip(
      userDayKey(lunchAt) !== userDayKey(snackAt),
      "both meals on one local day",
    );
    await page.goto(`/insights/nutrients?day=${userDayKey(lunchAt)}`);
    const meals = page.locator('[data-slot="day-event"][data-kind="meal"]');
    const lunch = meals.filter({ hasText: lunchName });
    await expect(lunch).toHaveCount(1);
    await expect(lunch).toContainText("Lunch, 520 kcal, 33 g protein");
    // A meal without a name reads as its type, with no type repeated.
    const snack = meals.filter({ hasText: "Snack" }).first();
    await expect(snack).toContainText("180 kcal");
    await shot(page, testInfo, "day-view-meals");

    await lunch.locator('[data-slot="day-event-link"]').click();
    await expect(page).toHaveURL(/\/insights\/nutrients\?.*meal=/);
    await expect(page.locator('[data-slot="meal-sheet"]')).toBeVisible();
  });

  test("the nutrients page lists the meals and opens the after-meal view", async ({
    page,
  }, testInfo) => {
    // A few pulse readings around the lunch, so the after-meal view has
    // something to compare; removed again at the end.
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    const pulseIds: string[] = [];
    for (const [minutes, value] of [
      [-20, 62],
      [10, 78],
      [25, 84],
    ] as const) {
      const res = await page.request.post("/api/measurements", {
        data: {
          type: "PULSE",
          value,
          // Both projects share the account and may post in the same
          // minute; a second apart, neither reading is a duplicate.
          measuredAt: new Date(
            lunchAt.getTime() +
              minutes * 60_000 +
              testInfo.parallelIndex * 1000,
          ).toISOString(),
        },
        headers: { origin: baseURL },
      });
      expect(res.ok()).toBe(true);
      pulseIds.push((await res.json()).data.id);
    }

    await page.goto("/insights/nutrients");
    const section = page.locator('[data-slot="nutrients-meals"]');
    await expect(section).toBeVisible();
    const rows = section.locator('[data-slot="nutrients-meal-row"]');
    await expect(rows.filter({ hasText: lunchName })).toHaveCount(1);
    await section.scrollIntoViewIfNeeded();
    await shot(page, testInfo, "nutrients-meals-list");

    await rows
      .filter({ hasText: lunchName })
      .locator('[data-slot="list-item-action"]')
      .click();
    const sheet = page.locator('[data-slot="meal-sheet"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-slot="meal-nutrients"]')).toContainText(
      "Protein",
    );
    await expect(sheet.locator('[data-slot="meal-after"]')).toBeVisible();
    await shot(page, testInfo, "meal-sheet-3h");

    await sheet.locator('[data-slot="meal-after-window-6"]').click();
    await expect(
      sheet.locator('[data-slot="meal-after-window-6"]'),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      sheet.locator('[data-slot="meal-after-heart-rate"]'),
    ).toBeVisible();
    await shot(page, testInfo, "meal-sheet-6h");

    for (const id of pulseIds) {
      await page.request.delete(`/api/measurements/${id}`, {
        headers: { origin: baseURL },
      });
    }
  });
});
