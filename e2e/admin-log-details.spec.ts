import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The admin logs open their rows, and a long row scrolls.
 *
 *   1. A login overview row opens its detail, a refused Bearer token's row
 *      included. The table had no detail at all, so the reason a refusal
 *      records (`details.reason`) could only be read from the CSV export.
 *   2. The app log detail scrolls. It set `overflow-hidden` on the dialog
 *      and scrolled an inner box, but the dialog is a grid whose row grows
 *      with its content, so the inner box never got shorter than the entry
 *      and the dialog clipped it: a long entry was cut off with no way down.
 *      Both details now use `ResponsiveSheet`, whose body is the scroll port.
 *
 * Desktop Chromium at 1440, where the clipping was reported.
 */

const BEARER_ROW = {
  id: "audit_e2e_bearer",
  action: "auth.bearer.failure",
  ipAddress: "203.0.113.7",
  location: null,
  asn: null,
  carrier: null,
  details: JSON.stringify({ reason: "revoked" }),
  createdAt: new Date("2026-12-07T10:00:00Z").toISOString(),
  user: { id: "u_e2e", username: "e2e-tester" },
  actor: null,
};

const LONG_EVENT = {
  timestamp: new Date("2026-12-07T10:00:00Z").toISOString(),
  duration_ms: 12,
  request_id: "req_e2e_long",
  trace_id: "trace_e2e_long_0001",
  level: "info",
  kind: "http",
  service: "healthlog",
  environment: "test",
  action: { name: "e2e.long.event" },
  http: { method: "GET", path: "/api/e2e", route: "/api/e2e", status: 200 },
  // Enough lines to outgrow any dialog height.
  meta: Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`line_${i}`, `value ${i}`]),
  ),
  last_line: "the end of the entry",
};

const SHEET_BODY = '[data-slot="responsive-sheet-body"]';

test.describe("admin log details", () => {
  test.use({
    storageState: STORAGE_STATE_PATH,
    viewport: { width: 1440, height: 900 },
  });

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium-desktop",
      "desktop Chromium, where the clipping was reported",
    );
    await page.route("**/api/admin/audit-log?*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            entries: [BEARER_ROW],
            meta: { total: 1, limit: 25, offset: 0, page: 1, perPage: 25 },
          },
          error: null,
        }),
      }),
    );
    await page.route("**/api/admin/audit-log/actions", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: { actions: ["auth.bearer.failure"] },
          error: null,
        }),
      }),
    );
    await page.route("**/api/admin/app-logs?*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: { events: [LONG_EVENT], meta: { total: 1, bufferMax: 500 } },
          error: null,
        }),
      }),
    );
  });

  test("a refused Bearer token's row opens its detail", async ({ page }) => {
    await page.goto("/admin/login-overview", { waitUntil: "domcontentloaded" });
    const row = page.locator('[data-slot="login-overview-row"]').first();
    await expect(row).toBeVisible({ timeout: 10_000 });
    // A click on the row, away from the action cell's button.
    await row.locator("td").last().click();
    const body = page.locator(SHEET_BODY);
    await expect(body).toBeVisible();
    await expect(body).toContainText('"reason": "revoked"');
  });

  test("a long app log entry scrolls to its end", async ({ page }) => {
    await page.goto("/admin/app-logs", { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: /e2e\.long\.event/ })
      .first()
      .click({ timeout: 10_000 });
    const body = page.locator(SHEET_BODY);
    await expect(body).toBeVisible();

    const { scrollHeight, clientHeight } = await body.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    // The entry is taller than the port, and the port fits the viewport.
    expect(scrollHeight).toBeGreaterThan(clientHeight);
    expect(clientHeight).toBeLessThanOrEqual(900);

    await body.hover();
    await page.mouse.wheel(0, scrollHeight);
    await expect
      .poll(() => body.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    await expect(page.getByText("the end of the entry")).toBeInViewport();
  });
});
