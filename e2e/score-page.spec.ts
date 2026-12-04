import AxeBuilder from "@axe-core/playwright";

import { aiBlockAvailable, serveAiBlock } from "./setup/ai-capabilities";
import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";
import { mockPopulatedInsights } from "./utils/mock-populated-insights";
import { berlinDay, mockScoreDetail } from "./utils/mock-score-detail";
import {
  expectNoHorizontalOverflow,
  settleForOverflowMeasurement,
} from "./utils/horizontal-overflow";

/**
 * The score page: one page for readiness, the sleep score, the
 * health score, stress and strain.
 *
 *   - the day picker, the card with the ring and 30 bars, the day's parts
 *     leading to their readings, "All values" and "Calculation";
 *   - a bar, the picker and a row of "All values" each pick a day, and the
 *     page asks the server for that day;
 *   - 7 and 30 days switch the bars;
 *   - the Calculation sheet lists criteria rows, no sentence, and one close
 *     control;
 *   - a score without parts shows no parts section;
 *   - nothing scrolls sideways at 360 px, and axe finds nothing in either
 *     theme.
 *
 * The payload is a route mock in the contract's shape; the server's answers
 * are pinned by the integration parity walk. Stable data attributes only.
 */

test.use({ storageState: STORAGE_STATE_PATH });

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const PAGE = '[data-slot="score-page"]';
const BARS = '[data-slot="score-day-bars"]';

test.describe("score page", () => {
  test.beforeEach(async ({ context }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    await context.addCookies([
      { name: "healthlog-locale", value: "en", url: baseURL },
    ]);
  });

  test("readiness: card, parts, closing rows, and a picked day", async ({
    page,
  }) => {
    const asked = await mockScoreDetail(page);
    await page.goto("/insights/scores/readiness");
    const root = page.locator(PAGE);
    await expect(root).toHaveAttribute("data-metric", "READINESS");

    // One heading; no assessment card, no anatomy, no old history chart.
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('[data-slot="insight-status-card"]')).toHaveCount(
      0,
    );
    await expect(page.locator('[data-slot="score-anatomy-view"]')).toHaveCount(
      0,
    );
    await expect(page.locator('[data-slot="score-trend-chart"]')).toHaveCount(
      0,
    );

    const head = page.locator('[data-slot="score-page-head"]');
    await expect(head.locator('[data-slot="score-ring"]')).toHaveAttribute(
      "data-band",
      "green",
    );
    await expect(head.locator(BARS)).toHaveAttribute("data-days", "30");

    // The parts, heaviest first, each leading to its readings.
    const parts = root.locator(
      '[data-slot="score-page-parts"] [data-slot="list-item"]',
    );
    await expect(parts).toHaveCount(5);
    await expect(parts.first()).toHaveAttribute("data-part", "rhr");
    await expect(
      parts.first().locator('[data-slot="list-item-action"]'),
    ).toHaveAttribute("href", "/insights/resting-pulse");
    await expect(
      parts.first().locator('[data-slot="list-item-meta"]'),
    ).toContainText("54 bpm");

    // 7 days, then back to 30.
    await head.locator('[data-slot="score-page-range"] button').first().click();
    await expect(head.locator(BARS)).toHaveAttribute("data-days", "7");
    await head.locator('[data-slot="score-page-range"] button').last().click();
    await expect(head.locator(BARS)).toHaveAttribute("data-days", "30");

    // The picker steps back one day, and the page asks for it.
    const picker = page.locator('[data-slot="score-day-picker"]:visible');
    await picker.locator("button").first().click();
    await expect.poll(() => asked.at(-1)).toBe(berlinDay(-1));

    // A bar picks its day.
    const bars = head.locator(`${BARS} .recharts-bar-rectangle`);
    await expect(bars).toHaveCount(30);
    await bars.nth(10).click();
    await expect.poll(() => asked.at(-1)).toBe(berlinDay(-19));

    // All values: every day, newest first; a row picks it.
    await page.locator('[data-row="all-values"] button').click();
    const values = page.locator(
      '[data-slot="score-page-values"] [data-slot="list-item"]',
    );
    await expect(values).toHaveCount(30);
    await values.nth(2).locator("button").click();
    await expect.poll(() => asked.at(-1)).toBe(berlinDay(-2));
    await expect(values).toHaveCount(0);

    // The long history stays a tap away: 90 days and the whole record.
    const history: number[] = [];
    await page.route(/\/api\/insights\/score-history\?/, (route) => {
      const days = Number(
        new URL(route.request().url()).searchParams.get("days"),
      );
      history.push(days);
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            score: "READINESS",
            days,
            points: Array.from({ length: 60 }, (_, i) => ({
              day: berlinDay(i - 89),
              value: 70,
              seamBreak: false,
            })),
            band: null,
            shortLabel: "Readiness",
          },
          error: null,
        }),
      });
    });
    await page.locator('[data-row="all-values"] button').click();
    const range = page.locator('[data-slot="score-page-values-range"] button');
    await range.nth(1).click();
    await expect.poll(() => history.at(-1)).toBe(90);
    await expect(
      page.locator('[data-slot="score-page-values"]'),
    ).toHaveAttribute("data-range", "90");
    // A day before the page's window opens in the day view.
    await expect(
      page
        .locator(
          '[data-slot="score-page-values"] [data-slot="list-item-action"]',
        )
        .last(),
    ).toHaveAttribute("href", new RegExp(`\\?day=${berlinDay(-89)}$`));
    await range.nth(2).click();
    await expect.poll(() => history.at(-1)).toBe(3650);
  });

  test("the Calculation sheet is criteria rows with one close control", async ({
    page,
  }) => {
    await mockScoreDetail(page);
    await page.goto("/insights/scores/readiness");
    await page.locator('[data-row="method"] button').click();
    const sheet = page.locator('[data-slot="score-method-sheet"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-row="origin"]')).toBeVisible();
    await expect(sheet.locator("[data-input]")).toHaveCount(2);
    await expect(sheet.locator("[data-band]")).toHaveCount(3);
    await expect(sheet.locator('[data-row="minimum"]')).toBeVisible();
    await expect(sheet.locator('[data-row="standard"]')).toBeVisible();
    // No sentence: every text in the sheet sits in a row or a heading.
    const loose = await sheet.evaluate(
      (el) =>
        [...el.querySelectorAll("p")].filter(
          (p) => !p.closest('[data-slot="list-item"]'),
        ).length,
    );
    expect(loose).toBe(0);
    // One way out: the X, no "Close" button beside it.
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /close/i })).toHaveCount(1);
  });

  test("the health score: the ring leads here and back", async ({ page }) => {
    await mockPopulatedInsights(page);
    await mockScoreDetail(page);
    await page.goto("/insights/health-score");
    await expect(page).toHaveURL(/\/insights\/scores\/health$/);
    await expect(page.locator(PAGE)).toHaveAttribute(
      "data-metric",
      "HEALTH_SCORE",
    );
    await expect(
      page.locator('[data-slot="score-page-parts"] [data-part]'),
    ).toHaveCount(4);
    await expect(page.locator('[data-slot="score-page-back"]')).toHaveAttribute(
      "href",
      "/insights",
    );
  });

  test("stress: no parts, the closing rows stay", async ({ page }) => {
    await mockScoreDetail(page);
    await page.goto("/insights/scores/stress");
    await expect(page.locator(PAGE)).toHaveAttribute(
      "data-metric",
      "STRESS_SCORE",
    );
    await expect(page.locator('[data-slot="score-page-parts"]')).toHaveCount(0);
    await expect(
      page.locator('[data-slot="score-page-closing"] [data-slot="list-item"]'),
    ).toHaveCount(2);
    // The retired recovery slug still lands somewhere.
    await page.goto("/insights/scores/recovery");
    await expect(page).toHaveURL(/\/insights\/(scores\/readiness|recovery)$/);
  });

  test("every score page is one build: same blocks, same heights, same gaps", async ({
    page,
  }) => {
    await mockScoreDetail(page);
    const shapes: Array<Record<string, unknown>> = [];
    const withParts: Array<{ slug: string; headingToCard: number }> = [];
    for (const slug of ["readiness", "health", "sleep", "stress", "strain"]) {
      await page.goto(`/insights/scores/${slug}`);
      await expect(page.locator(BARS)).toBeVisible();
      const m = await page.evaluate(() => {
        const box = (sel: string) =>
          document.querySelector(sel)?.getBoundingClientRect() ?? null;
        const heights = (sel: string) =>
          [...document.querySelectorAll(sel)].map((el) =>
            Math.round(el.getBoundingClientRect().height),
          );
        const head = box('[data-slot="score-page-head"]')!;
        const closing = box('[data-slot="score-page-closing"]')!;
        const parts = document.querySelector('[data-slot="score-page-parts"]');
        const partsCard = parts?.querySelector('[data-slot="list-group"]');
        const partsTitle = parts?.querySelector("h2");
        // The first block under the head card: the parts section when the
        // score has parts, the closing rows when it has none.
        const next = (parts ??
          document.querySelector(
            '[data-slot="score-page-closing"]',
          ))!.getBoundingClientRect();
        return {
          order: [
            ...document.querySelectorAll(
              '[data-slot="score-day-picker"], [data-slot="score-page-head"], [data-slot="score-page-parts"], [data-slot="score-page-closing"]',
            ),
          ]
            .filter((el) => el.getBoundingClientRect().height > 0)
            .map((el) => el.getAttribute("data-slot"))
            .filter((slot) => slot !== "score-page-parts"),
          headHeight: Math.round(head.height),
          pickerButtons: [
            ...new Set(heights('[data-slot="score-day-picker"] button')),
          ],
          rangeHeight: heights('[data-slot="score-page-range"]'),
          rowHeights: [
            ...new Set(
              heights('[data-slot="score-page"] [data-slot="list-item"]'),
            ),
          ].sort(),
          closingHeight: Math.round(closing.height),
          headToNext: Math.round(next.top - head.bottom),
          headingToCard:
            partsCard && partsTitle
              ? Math.round(
                  partsCard.getBoundingClientRect().top -
                    partsTitle.getBoundingClientRect().bottom,
                )
              : null,
        };
      });
      const { headingToCard, ...shape } = m;
      shapes.push(shape);
      if (headingToCard !== null) withParts.push({ slug, headingToCard });
      // A row is one height (a hairline may round it up by one).
      for (const h of m.rowHeights) expect([56, 57]).toContain(h);
      // 16 px between two cards.
      expect(m.headToNext, slug).toBe(16);
    }
    for (const shape of shapes.slice(1)) expect(shape).toEqual(shapes[0]);
    // The mock gives readiness and the health score their parts.
    expect(withParts.map((p) => p.slug)).toEqual(["readiness", "health"]);
    // 12 px between a heading and its card.
    for (const p of withParts) expect(p.headingToCard, p.slug).toBe(12);
  });

  test("nothing scrolls sideways at 360 px", async ({ page }) => {
    await mockScoreDetail(page);
    await page.setViewportSize({ width: 360, height: 800 });
    for (const slug of ["readiness", "health", "sleep"]) {
      await page.goto(`/insights/scores/${slug}`);
      await expect(page.locator(BARS)).toBeVisible();
      await settleForOverflowMeasurement(page);
      await expectNoHorizontalOverflow(page, `/insights/scores/${slug} @360px`);
    }
  });

  test("the page's last line scrolls clear of the Coach button at 390 px", async ({
    page,
  }) => {
    // The button shows where the Coach can answer.
    await serveAiBlock(page, aiBlockAvailable());
    await mockScoreDetail(page);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const slug of ["health", "readiness", "sleep"]) {
      await page.goto(`/insights/scores/${slug}`);
      await expect(page.locator(BARS)).toBeVisible();
      const fab = page.locator('[data-slot="coach-fab"]');
      await expect(fab).toBeVisible();
      await expect(
        page.locator(
          '[data-slot="insights-subpage"] [data-slot="medical-disclaimer"]',
        ),
      ).toBeVisible();
      await page.evaluate(() => {
        const main = document.getElementById("main-content")!;
        main.scrollTop = main.scrollHeight;
      });
      // The rows the page ends with, and the disclaimer under them.
      const boxes = await page
        .locator(
          `${PAGE} [data-slot="score-page-closing"] [data-slot="list-item"], [data-slot="insights-subpage"] [data-slot="medical-disclaimer"]`,
        )
        .evaluateAll((els) =>
          els.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              top: r.top,
              bottom: r.bottom,
              left: r.left,
              right: r.right,
            };
          }),
        );
      expect(boxes.length).toBeGreaterThanOrEqual(3);
      const f = (await fab.boundingBox())!;
      for (const b of boxes) {
        const overlaps =
          b.bottom > f.y &&
          b.top < f.y + f.height &&
          b.right > f.x &&
          b.left < f.x + f.width;
        expect(overlaps, `/insights/scores/${slug}: ${JSON.stringify(b)}`).toBe(
          false,
        );
      }
      // The last line ends above the button, not merely beside it.
      const lastBottom = Math.max(...boxes.map((b) => b.bottom));
      expect(f.y - lastBottom).toBeGreaterThanOrEqual(12);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await mockScoreDetail(page);
      await page.goto("/insights/scores/readiness");
      await expect(page.locator(BARS)).toBeVisible();
      const results = await new AxeBuilder({ page })
        .include("#main-content")
        .withTags(WCAG)
        .analyze();
      expect(results.violations.map((v) => v.id)).toEqual([]);
    });
  }
});
