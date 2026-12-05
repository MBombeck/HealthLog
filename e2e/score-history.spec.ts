import type { Page } from "@playwright/test";

import { SCORE_HISTORY_STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";
import type { DailyDigest } from "@/lib/daily/digest";
import { DIGEST_AI_AVAILABLE } from "@/__tests__/helpers/ai-capability-fixtures";

/**
 * The dashboard's top card switch: it goes away when the layout settings
 * switch it off, and comes back when they switch it on. (The score pages'
 * course moved to `score-page.spec.ts`.) The layout is this account's own,
 * saved for real. Stable data attributes only.
 */

test.use({ storageState: SCORE_HISTORY_STORAGE_STATE_PATH });
// Every test writes this one account's layout blob, a Serializable
// read-modify-write; run in parallel they would abort each other's write.
test.describe.configure({ mode: "serial" });

/**
 * One call on the browser's own session, sent with the page's own fetch.
 *
 * Every Playwright API context in the runner shares one keep-alive agent,
 * which can hand out a socket the server already closed on its idle timeout;
 * the call then dies with `read ECONNRESET` (the top card's layout reset did,
 * in its afterEach). The page opens its own connection. A page that has not
 * navigated yet has no origin to fetch against, so it first opens the public
 * version endpoint.
 */
async function sessionCall(
  page: Page,
  method: "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<number> {
  if (!page.url().startsWith("http")) {
    await page.goto("/api/version", { waitUntil: "domcontentloaded" });
  }
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers:
          body === undefined
            ? undefined
            : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return res.status;
    },
    { method, path, body },
  );
}

async function resetLayout(page: Page) {
  expect(await sessionCall(page, "DELETE", "/api/dashboard/widgets")).toBe(200);
}

const DIGEST: DailyDigest = {
  generatedAt: new Date().toISOString(),
  ai: DIGEST_AI_AVAILABLE,
  phase: "final",
  sleepPending: false,
  score: {
    value: 82,
    band: "green",
    delta: null,
    deltaReason: "first_eligibility_window",
    steadyWeeks: 2,
  },
  topSignal: null,
  signalLine: null,
  briefingLead: null,
  lead: null,
  today: [],
  restMode: null,
  line: "Your health score today is 82.",
  worthALook: [],
  asks: [],
  justIn: null,
  reactionLine: null,
};

test.describe("the dashboard's top card", () => {
  test.afterEach(async ({ page }) => {
    // Leave the account's layout at its defaults for the next run.
    await resetLayout(page);
  });

  test("switches off and on from the layout settings", async ({ page }) => {
    await resetLayout(page);
    await page.route(/\/api\/daily\/digest(\?|$)/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: DIGEST, error: null }),
      }),
    );

    // The dashboard states the switch on its root. What the card shows
    // depends on the day's digest, which the server renders into the page
    // before any route mock can answer, so the switch is asserted there and
    // not on the card's content.
    const dashboard = page.locator("[data-today-card]");
    const scores = page.locator('[data-slot="today-scores"]');
    await page.goto("/");
    await expect(dashboard).toHaveAttribute("data-today-card", "on");

    async function flip(expected: "checked" | "unchecked") {
      await page.goto("/settings/layout/dashboard");
      const toggle = page.locator('[data-slot="today-card-switch"]');
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(toggle).toHaveAttribute("data-state", expected);
      const saved = page.waitForResponse(
        (res) =>
          res.url().includes("/api/dashboard/widgets") &&
          res.request().method() === "PUT",
      );
      await page
        .locator('[data-slot="settings-dashboard-layout-save"]')
        .click();
      const response = await saved;
      expect(response.status()).toBe(200);
      const body = response.request().postDataJSON() as {
        todayCardVisible?: boolean;
      };
      expect(body.todayCardVisible).toBe(expected === "checked");
    }

    await flip("unchecked");
    await page.goto("/");
    await expect(dashboard).toHaveAttribute("data-today-card", "off");
    await expect(scores).toHaveCount(0);
    await expect(
      page.locator('[data-slot="today-scores-skeleton"]'),
    ).toHaveCount(0);

    // A phone width shows no score row either.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(scores).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });

    await flip("checked");
    await page.goto("/");
    await expect(dashboard).toHaveAttribute("data-today-card", "on");
  });
});
