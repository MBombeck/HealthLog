import type { Page } from "@playwright/test";

import { expect, test } from "./setup/test";
import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * "Delete all cycle data" while cycle tracking is off: Settings, Delete or
 * reset is the way in then, because the cycle page is closed. The deletion and the
 * read behind the card are mocked, so the shared account keeps its rows; the
 * route is held by `tests/integration/cycle-purge.test.ts`.
 */
async function mockCycleData(
  page: Page,
  deleteStatus: number,
  wentThrough: boolean,
) {
  const calls = { deletes: 0 };
  let stored = true;
  await page.route("**/api/auth/me", async (route) => {
    const res = await route.fetch();
    const body = await res.json().catch(() => null);
    if (!body?.data) return route.fulfill({ response: res });
    body.data.modules = { ...body.data.modules, cycle: false };
    return route.fulfill({
      response: res,
      body: JSON.stringify(body),
      headers: { ...res.headers(), "content-type": "application/json" },
    });
  });
  await page.route("**/api/auth/me/cycle-prefs", (route) =>
    route.fulfill({
      json: {
        data: {
          hasCycleData: stored,
          cycleDataDeletedAt: stored ? null : "2026-01-02T03:04:05.678Z",
        },
        error: null,
      },
    }),
  );
  await page.route("**/api/cycle/all", (route) => {
    calls.deletes += 1;
    // A gateway can time out before the delete or after it.
    if (wentThrough) stored = false;
    return route.fulfill({
      status: deleteStatus,
      json:
        deleteStatus === 200
          ? { data: { purged: true }, error: null }
          : { data: null, error: "Gateway timeout" },
    });
  });
  return calls;
}

test.describe("delete all cycle data with tracking off", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  for (const status of [200, 504]) {
    test(`asks first, deletes once, and the card goes (answer ${status})`, async ({
      page,
    }) => {
      const calls = await mockCycleData(page, status, true);
      await page.goto("/settings/advanced");
      const card = page.locator('[data-slot="cycle-data-delete-card"]');
      await card.locator('[data-slot="cycle-data-delete-trigger"]').click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      expect(calls.deletes).toBe(0);

      await dialog.locator('[data-slot="cycle-data-delete-confirm"]').click();
      await expect(dialog).toBeHidden();
      await expect(card).toHaveCount(0);
      expect(calls.deletes).toBe(1);
      await expect(page.getByText("Cycle data deleted")).toBeVisible();
    });
  }

  test("says so when the answer leaves it open, and does not repeat it", async ({
    page,
  }) => {
    const calls = await mockCycleData(page, 504, false);
    await page.goto("/settings/advanced");
    await page.locator('[data-slot="cycle-data-delete-trigger"]').click();
    await page.locator('[data-slot="cycle-data-delete-confirm"]').click();
    await expect(
      page.getByText("No clear answer from the server"),
    ).toBeVisible();
    await expect(
      page.locator('[data-slot="cycle-data-delete-card"]'),
    ).toBeVisible();
    expect(calls.deletes).toBe(1);
  });
});
