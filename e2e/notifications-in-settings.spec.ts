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

  test("the old address lands on the per-channel group", async ({ page }) => {
    await page.goto("/notifications");
    await expect(page).toHaveURL(/\/settings\/notifications#per-channel$/);

    const group = page.locator('[data-slot="notification-matrix"]');
    await expect(group).toBeVisible();
    await expect(group).toHaveAttribute("id", "per-channel");

    // One channel: a plain list of switches at every width, no channel
    // column. The security alert is its card's, not the group's.
    await expect(group.locator("table")).toHaveCount(0);
    await expect(group.getByRole("switch")).toHaveCount(1);
    await expect(
      group.getByRole("switch", { name: "Medication reminder - Telegram" }),
    ).toBeVisible();
  });

  test("one channel: a kind saved off on it shows off in its card, and switching it on writes it", async ({
    page,
  }) => {
    // A row saved before the cards owned their kinds: the low-stock warning
    // off on the only channel. The card's own switch alone would read on while
    // nothing arrives.
    const writes: unknown[] = [];
    await page.route("**/api/notifications/preferences", (route) => {
      if (route.request().method() === "PUT") {
        writes.push(route.request().postDataJSON());
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ data: { ok: true }, error: null }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            ...PREFERENCES,
            preferences: [
              {
                channelId: "e2e-channel",
                eventType: "MEDICATION_LOW_STOCK",
                enabled: false,
              },
            ],
            eventTypes: [...PREFERENCES.eventTypes, "MEDICATION_LOW_STOCK"],
            eventDefaults: {
              ...PREFERENCES.eventDefaults,
              MEDICATION_LOW_STOCK: true,
            },
          },
          error: null,
        }),
      });
    });

    await page.goto("/settings/notifications");
    // One switch for the kind on the page: the card's. The per-channel group
    // does not list it a second time.
    await expect(
      page.getByRole("switch", { name: "Medication stock low - Telegram" }),
    ).toHaveCount(0);
    const card = page.getByRole("switch", { name: "Toggle low-stock alerts" });
    await expect(card).toHaveCount(1);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-state", "unchecked");

    await card.click();
    await expect
      .poll(() => writes)
      .toEqual([
        {
          channelId: "e2e-channel",
          eventType: "MEDICATION_LOW_STOCK",
          enabled: true,
        },
      ]);
  });
});
