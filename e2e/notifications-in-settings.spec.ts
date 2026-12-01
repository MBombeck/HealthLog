import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The per-channel matrix is the last group of Settings > Notifications. It
 * was a page of its own at `/notifications`; that address now forwards to
 * `/settings/notifications#per-channel`, so a bookmark or an installed PWA's
 * cached link still lands on the switches.
 *
 * The preferences payload is mocked so the group renders with one channel
 * whatever the seeded account has set up.
 */
const PREFERENCES = {
  channels: [
    {
      id: "e2e-channel",
      type: "TELEGRAM",
      label: "Telegram",
      enabled: true,
      globallyEnabled: true,
    },
  ],
  preferences: [],
  eventTypes: ["MEDICATION_REMINDER", "SECURITY_ALERT"],
  eventDefaults: { MEDICATION_REMINDER: true, SECURITY_ALERT: true },
};

test.describe("notifications per channel live in Settings", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test.beforeEach(async ({ page }) => {
    await page.route("**/api/notifications/preferences", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ data: PREFERENCES, error: null }),
          })
        : route.continue(),
    );
  });

  test("the old address answers with a permanent redirect", async ({
    page,
  }) => {
    const res = await page.request.get("/notifications", { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(res.headers()["location"]).toBe(
      "/settings/notifications#per-channel",
    );
  });

  test("the old address lands on the per-channel group", async ({
    page,
    isMobile,
  }) => {
    await page.goto("/notifications");
    await expect(page).toHaveURL(/\/settings\/notifications#per-channel$/);

    const group = page.locator('[data-slot="notification-matrix"]');
    await expect(group).toBeVisible();
    await expect(group).toHaveAttribute("id", "per-channel");

    if (isMobile) {
      // One row per kind; a tap opens that kind's channel switches.
      const row = group.locator(
        '[data-slot="notifications-kinds"] [data-event-type="MEDICATION_REMINDER"]',
      );
      await expect(row).toBeVisible();
      await row.click();
      await expect(
        page.getByRole("switch", { name: /- Telegram$/ }),
      ).toBeVisible();
    } else {
      // One reminder row; the security alert is its card's, not the table's.
      await expect(group.getByRole("switch")).toHaveCount(1);
      await expect(
        page.getByRole("switch", { name: "Medication reminder - Telegram" }),
      ).toBeVisible();
    }
  });
});
