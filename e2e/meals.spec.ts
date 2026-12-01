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
  if (dir) {
    await page.screenshot({
      path: `${dir}/${name}-${testInfo.project.name}.png`,
    });
  }
}

/** `minutes` ago, to the minute, so the meal is in the past and in the list. */
function minutesAgo(minutes: number): Date {
  const d = new Date(Date.now() - minutes * 60_000);
  d.setSeconds(0, 0);
  return d;
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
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
  const lunchAt = minutesAgo(40);
  const snackAt = minutesAgo(70);

  test.beforeEach(async ({ page, context }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await context.addCookies([
      { name: "healthlog-locale", value: "en", url: baseURL },
    ]);
    const ext = `${RUN}-${testInfo.project.name}-${testInfo.title.length}`;
    ids = [`${ext}-a`, `${ext}-b`];
    const result = await postMeals(page.request, baseURL, {
      meals: [
        {
          externalId: ids[0],
          occurredAt: lunchAt.toISOString(),
          name: "Lentil soup",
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
      localDayKey(lunchAt) !== localDayKey(snackAt),
      "both meals on one local day",
    );
    await page.goto(`/insights/nutrients?day=${localDayKey(lunchAt)}`);
    const meals = page.locator('[data-slot="day-event"][data-kind="meal"]');
    await expect(meals).toHaveCount(2);
    // Oldest first, like every entry of the day.
    await expect(meals.nth(0)).toContainText("Snack");
    await expect(meals.nth(0)).toContainText("180 kcal");
    await expect(meals.nth(1)).toContainText("Lentil soup");
    await expect(meals.nth(1)).toContainText("Lunch, 520 kcal, 33 g protein");
    await shot(page, testInfo, "day-view-meals");

    await meals.nth(1).locator('[data-slot="day-event-link"]').click();
    await expect(page).toHaveURL(/\/insights\/nutrients\?.*meal=/);
    await expect(page.locator('[data-slot="meal-sheet"]')).toBeVisible();
  });

  test("the nutrients page lists the meals and opens the after-meal view", async ({
    page,
  }, testInfo) => {
    await page.goto("/insights/nutrients");
    const section = page.locator('[data-slot="nutrients-meals"]');
    await expect(section).toBeVisible();
    const rows = section.locator('[data-slot="nutrients-meal-row"]');
    await expect(rows.filter({ hasText: "Lentil soup" })).toHaveCount(1);
    await section.scrollIntoViewIfNeeded();
    await shot(page, testInfo, "nutrients-meals-list");

    await rows
      .filter({ hasText: "Lentil soup" })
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
    await shot(page, testInfo, "meal-sheet-6h");
  });
});
