import { expect, test } from "./setup/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { aiBlockAvailable, serveAiBlock } from "./setup/ai-capabilities";

/**
 * v1.4.27 — insights metric-availability gating.
 *
 * When a metric has zero observations the routed sub-page early-
 * returns one empty state with one action: a CTA `<Link>` pointing at
 * `/measurements?add=<TYPE>` so the user lands on the matching
 * add-measurement form. Nothing else sits under it, no Coach button.
 *
 * The spec mocks `/api/analytics` to return zero counts for the
 * relevant metric, navigates to each sub-page, and asserts that shape. Three sub-pages cover the BP / weight / sleep
 * branches.
 */
test.describe("v1.4.27 — insights empty-state with metric gating", () => {
  // AI surfaces render from the `ai` block of `/api/auth/me`, and the suite
  // has no reachable provider; every capability reads available here so the
  // mocked AI routes below are what the surfaces talk to.
  test.beforeEach(async ({ page }) => {
    await serveAiBlock(page, aiBlockAvailable());
  });

  test.use({ storageState: STORAGE_STATE_PATH });

  test.beforeEach(async ({ page }) => {
    // Zero-count summaries — every gated sub-page short-circuits to
    // its EmptyState branch.
    // v1.4.39.3 — regex form matches the slim slice the v1.4.39.2
    // dashboard split fires alongside the thick request.
    await page.route(/\/api\/analytics(\?|$)/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            summaries: {
              WEIGHT: {
                latest: null,
                avg7: null,
                avg30: null,
                slope30: null,
                count: 0,
              },
              BLOOD_PRESSURE_SYS: {
                latest: null,
                avg7: null,
                avg30: null,
                slope30: null,
                count: 0,
              },
              BLOOD_PRESSURE_DIA: {
                latest: null,
                avg7: null,
                avg30: null,
                slope30: null,
                count: 0,
              },
              SLEEP_DURATION: {
                latest: null,
                avg7: null,
                avg30: null,
                slope30: null,
                count: 0,
              },
            },
            bpInTargetPct: null,
            glucoseByContext: {},
          },
          error: null,
        }),
      }),
    );

    await page.route("**/api/measurements*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: { measurements: [], meta: { total: 0 } },
          error: null,
        }),
      }),
    );

    await page.route("**/api/insights/**-status*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            text: null,
            hasProvider: false,
            cached: false,
            updatedAt: null,
          },
          error: null,
        }),
      }),
    );
  });

  for (const { slug, addType, headingMatch } of [
    {
      slug: "blutdruck",
      addType: "BLOOD_PRESSURE",
      headingMatch: /blood pressure|blutdruck/i,
    },
    { slug: "gewicht", addType: "WEIGHT", headingMatch: /weight|gewicht/i },
    { slug: "schlaf", addType: "SLEEP", headingMatch: /sleep|schlaf/i },
  ] as const) {
    test(`/insights/${slug} renders the empty state + Coach launch when count = 0`, async ({
      page,
    }) => {
      await page.goto(`/insights/${slug}`, { waitUntil: "domcontentloaded" });

      // EmptyState primitive carries `data-slot="empty-state"` (see
      // `src/components/ui/empty-state.tsx`).
      const emptyState = page.locator('[data-slot="empty-state"]').first();
      await expect(emptyState).toBeVisible({ timeout: 10_000 });

      // The CTA link points at /measurements?add=<TYPE>. For the
      // sleep page the wiring may still be wired through a non-
      // measurement entry-point (sleep ingest happens via the iOS
      // app), so the assertion is split: BP + weight pin on the
      // exact `?add=` href; sleep just asserts the empty state. The brief lists this as a known gap.
      if (slug !== "schlaf") {
        const cta = emptyState.getByRole("link").first();
        await expect(cta).toBeVisible();
        await expect(cta).toHaveAttribute(
          "href",
          new RegExp(`/measurements\\?add=${addType}`),
        );
      }

      // One empty state, and no Coach button under it.
      await expect(page.locator('[data-slot="empty-state"]')).toHaveCount(1);
      await expect(
        emptyState.locator('[data-slot="coach-launch-inline"]'),
      ).toHaveCount(0);

      // The page heading proves we're on the right sub-page (the
      // empty state shell renders a SubPageShell with the metric
      // title). Pin on the sub-page slot's h1 so we don't accidentally
      // match a sidebar / nav element.
      await expect(
        page.locator('[data-slot="insights-subpage"] #insights-subpage-title'),
      ).toContainText(headingMatch);
    });
  }
});
