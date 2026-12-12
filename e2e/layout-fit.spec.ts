import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./setup/test";
import {
  MOBILE_ROUTES_STORAGE_STATE_PATH,
  STORAGE_STATE_PATH,
} from "./setup/global-setup";
import {
  expectNoHorizontalOverflow,
  settleForOverflowMeasurement,
} from "./utils/horizontal-overflow";
import { mockPopulatedInsights } from "./utils/mock-populated-insights";
import { settleBeforeMeasure } from "./utils/settle";
import {
  clickNext,
  fillStep1Name,
  fillStep3Dose,
  openCreateWizard,
  pickTreatmentRow,
  stubDashboardAnalytics,
} from "./medications-wizard-helpers";

/**
 * The places that broke at 390 px, measured by their boxes: text that ran
 * under a button, a sentence squeezed into a 100 px column beside its action,
 * a line wider than its tile, a pill cut by the edge of its row, and a button
 * group that ended in a one-button line. In a grid of cards, every card keeps
 * its column width at 1440 px, the last one too, and a phone shows one
 * column. UI standards §11 and §21.
 *
 * Each check builds the case it needs (an empty list, a readiness row with a
 * fix, a long score line) instead of hoping the seeded record has it, so it
 * cannot pass on a page that happens not to show the spot.
 */

const WIDTH = 390;
/** `beside-action`'s floor: 12 rem. */
const TEXT_FLOOR = 192;

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  expect(b, "element has a box").not.toBeNull();
  return b!;
}

function overlaps(a: Box, b: Box): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 1 && h > 1;
}

/**
 * Text and its action: never on top of each other, and side by side only
 * while the text keeps its floor, or fits on one line.
 */
async function expectReadableBesideAction(
  textLocator: Locator,
  actionLocator: Locator,
  where: string,
) {
  const text = await box(textLocator);
  const action = await box(actionLocator);
  expect(overlaps(text, action), `${where}: action covers the text`).toBe(
    false,
  );
  const sideBySide =
    action.y < text.y + text.height - 1 && text.y < action.y + action.height;
  if (!sideBySide) return;
  // Every paragraph one line high: the text did not have to wrap.
  const oneLine = await textLocator.evaluate((el) => {
    const paragraphs = el.matches("p") ? [el] : [...el.querySelectorAll("p")];
    return paragraphs.every((p) => {
      const lineHeight = parseFloat(getComputedStyle(p).lineHeight) || 20;
      return p.getBoundingClientRect().height < lineHeight * 1.5;
    });
  });
  if (oneLine) return;
  expect(
    text.width,
    `${where}: text squeezed to ${text.width.toFixed(0)}px beside its action`,
  ).toBeGreaterThanOrEqual(TEXT_FLOOR - 1);
}

async function settle(page: Page) {
  await expect(page.locator("main")).toBeVisible();
  await page.waitForLoadState("networkidle").catch(() => {});
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0, {
    timeout: 30_000,
  });
  await page.evaluate(() => document.fonts.ready);
}

test.describe("layout at 390 px", () => {
  test.use({
    storageState: MOBILE_ROUTES_STORAGE_STATE_PATH,
    viewport: { width: WIDTH, height: 844 },
    openFolds: false,
  });

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-mobile", "mobile-only spec");
  });

  test("an empty state's action never covers its title", async ({ page }) => {
    const empty = JSON.stringify({ data: [], error: null });
    for (const path of ["/api/allergies", "/api/family-history"]) {
      await page.route(
        (url) => url.pathname === path,
        (route) =>
          route.request().method() === "GET"
            ? route.fulfill({ contentType: "application/json", body: empty })
            : route.continue(),
      );
    }
    await page.goto("/settings/anamnesis");
    await settle(page);

    const states = page.locator(
      '[data-slot="empty-state"]:has([data-slot="empty-state-action"])',
    );
    await expect(states).toHaveCount(2);
    for (let i = 0; i < 2; i += 1) {
      const state = states.nth(i);
      await state.scrollIntoViewIfNeeded();
      const title = state.locator('[data-slot="empty-state-title"]');
      await expectReadableBesideAction(
        title,
        state.locator('[data-slot="empty-state-action"]'),
        `empty state ${i + 1}`,
      );
      const clipped = await title.evaluate(
        (el) => el.scrollWidth > el.clientWidth + 1,
      );
      expect(clipped, `empty state ${i + 1}: title clipped`).toBe(false);
    }
    await settleForOverflowMeasurement(page);
    await expectNoHorizontalOverflow(page, "/settings/anamnesis");
  });

  test("a readiness row keeps its sentence readable beside its fix", async ({
    page,
  }) => {
    // The first signal is put into the state that offers a fix, with a long
    // detail line, whatever the test server's backups look like.
    await page.route("**/api/admin/recovery-readiness", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as {
        data: {
          signals: Array<{ state: string; fixPath: string; detail: unknown }>;
        };
      };
      const first = json.data.signals[0]!;
      first.state = "attention";
      first.fixPath = "/admin/backups";
      first.detail =
        "The dump directory is not writable and no external bucket is set up, so no dump is kept anywhere.";
      await route.fulfill({ response, json });
    });
    await page.goto("/admin");
    await settle(page);

    const rows = page.locator('[data-testid^="recovery-signal-"]:has(a)');
    expect(await rows.count()).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < (await rows.count()); i += 1) {
      const row = rows.nth(i);
      await row.scrollIntoViewIfNeeded();
      const text = row.locator("p").first().locator("xpath=..");
      await expectReadableBesideAction(
        text,
        row.locator("a"),
        `readiness row ${i + 1}`,
      );
    }
    await settleForOverflowMeasurement(page);
    await expectNoHorizontalOverflow(page, "/admin");
  });

  test("a score name stays inside its tile and the pill row fades at its edge", async ({
    page,
  }) => {
    // A score has a tile only with a value, so the scores are served.
    await mockPopulatedInsights(page);
    await page.goto("/insights");
    await settle(page);

    // A name longer than any a tile writes (the tile carries no meta line,
    // only its name), measured in the same task that writes it, so no render
    // can put the short one back first.
    const tile = page
      .locator('[data-slot="score-ring-tile"][data-size="compact"]')
      .first();
    await expect(tile).toBeVisible();
    const fit = await tile.evaluate((el) => {
      const line = el.querySelector<HTMLElement>(
        '[data-slot="tile-header"] [data-slot="card-title"]',
      )!;
      line.textContent =
        "Aktivität: braucht Aufmerksamkeit seit mehreren Wochen, Schlaf unruhig";
      const t = el.getBoundingClientRect();
      const l = line.getBoundingClientRect();
      return {
        left: l.left - t.left,
        right: t.right - l.right,
        width: l.width,
      };
    });
    expect(
      Math.min(fit.left, fit.right),
      `a ${fit.width.toFixed(0)}px line runs past its tile`,
    ).toBeGreaterThanOrEqual(-1);

    // The pill row overflows at 390 px and fades at the edge it continues
    // past, not at the one it starts from.
    const scroller = page.locator('[data-slot="insights-tab-strip-scroller"]');
    const fade = await scroller.evaluate((el) => {
      el.scrollLeft = 0;
      const style = getComputedStyle(el);
      return {
        overflows: el.scrollWidth > el.clientWidth + 1,
        mask: style.maskImage || style.webkitMaskImage,
        start: style.getPropertyValue("--scroll-fade-start").trim(),
        end: style.getPropertyValue("--scroll-fade-end").trim(),
      };
    });
    expect(fade.overflows, "the pill row fits; nothing to check").toBe(true);
    expect(fade.mask).not.toBe("none");
    expect(fade.start).toBe("0px");
    expect(parseFloat(fade.end)).toBeGreaterThanOrEqual(24);

    await settleForOverflowMeasurement(page);
    await expectNoHorizontalOverflow(page, "/insights");
  });
});

test.describe("layout at 390 px, medication wizard", () => {
  test.use({
    storageState: STORAGE_STATE_PATH,
    viewport: { width: WIDTH, height: 844 },
  });

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-mobile", "mobile-only spec");
  });

  test("the tablets-per-dose buttons end in full rows", async ({ page }) => {
    test.slow();
    await stubDashboardAnalytics(page);
    await openCreateWizard(page);
    await fillStep1Name(page, { name: "Ramipril" });
    await clickNext(page);
    await pickTreatmentRow(page, "bloodPressure");
    await clickNext(page);
    await fillStep3Dose(page, { amount: "5" });

    const group = page.locator(
      '[data-slot="wizard-units-per-dose"] [role="group"]',
    );
    await expect(group).toBeVisible();
    const g = await box(group);
    const buttons = group.locator("button");
    const boxes = await Promise.all(
      Array.from({ length: await buttons.count() }, (_, i) =>
        box(buttons.nth(i)),
      ),
    );
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    const rows = new Map<number, Box[]>();
    for (const b of boxes) {
      const key = Math.round(b.y);
      rows.set(key, [...(rows.get(key) ?? []), b]);
    }
    expect(
      rows.size,
      "the buttons fit one row; nothing to check",
    ).toBeGreaterThan(1);
    for (const [y, row] of rows) {
      const right = Math.max(...row.map((b) => b.x + b.width));
      expect(
        right,
        `the row at y=${y} ends ${(g.x + g.width - right).toFixed(0)}px short`,
      ).toBeGreaterThanOrEqual(g.x + g.width - 1);
    }
    for (const b of boxes) {
      expect(b.x + b.width, "a button runs past the group").toBeLessThanOrEqual(
        g.x + g.width + 1,
      );
    }
  });
});

/**
 * Fills every card grid on the given pages with one to seven copies of its
 * first card in turn, so every count is laid out whatever the record holds,
 * and returns each card's width per count.
 */
async function measureCardGrids(page: Page, paths: string[]) {
  const out: Array<{
    path: string;
    kind: string;
    index: number;
    count: number;
    grid: number;
    widths: number[];
  }> = [];
  for (const path of paths) {
    await page.goto(path);
    await settle(page);
    await settleForOverflowMeasurement(page);
    const results = await page.evaluate(() => {
      const res: Array<{
        kind: string;
        index: number;
        count: number;
        grid: number;
        widths: number[];
      }> = [];
      const grids = [
        ...document.querySelectorAll<HTMLElement>(".card-grid, .card-grid-2"),
      ].filter(
        (g) => g.getBoundingClientRect().width > 0 && g.firstElementChild,
      );
      for (const [index, grid] of grids.entries()) {
        const kind = grid.classList.contains("card-grid-2")
          ? "card-grid-2"
          : "card-grid";
        const originals = [...grid.children];
        for (let count = 1; count <= 7; count += 1) {
          grid.replaceChildren(
            ...Array.from({ length: count }, () =>
              originals[0]!.cloneNode(true),
            ),
          );
          res.push({
            kind,
            index,
            count,
            grid: grid.getBoundingClientRect().width,
            widths: [...grid.children].map(
              (kid) => kid.getBoundingClientRect().width,
            ),
          });
        }
        grid.replaceChildren(...originals);
      }
      return res;
    });
    for (const r of results) out.push({ path, ...r });
  }
  return out;
}

const CARD_GRID_PATHS = [
  "/insights",
  "/insights/sleep",
  "/insights/mood",
  "/insights/medications",
  "/medications",
  "/labs",
];

/** Pages whose records or tools stand as cards: none may stack them. */
const ONE_COLUMN_GRID_PATHS = [
  ...CARD_GRID_PATHS,
  "/",
  "/mental-wellbeing",
  "/care",
  "/vaccinations",
  "/documents",
  "/insights/catalog",
  "/coach/plans",
  "/achievements",
  "/settings/integrations",
  "/settings/modules",
];

test.describe("card grids at 390 px", () => {
  test.use({
    storageState: MOBILE_ROUTES_STORAGE_STATE_PATH,
    viewport: { width: WIDTH, height: 844 },
    openFolds: false,
  });

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-mobile", "mobile-only spec");
  });

  test("a card grid is one column on a phone", async ({ page }) => {
    const results = await measureCardGrids(page, CARD_GRID_PATHS);
    expect(results.length, "no card grid on the pages").toBeGreaterThan(0);
    for (const r of results) {
      for (const w of r.widths) {
        expect(
          Math.abs(w - r.grid),
          `${r.path} ${r.kind}: with ${r.count} a card is ${w.toFixed(0)}px in a ${r.grid.toFixed(0)}px grid`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
});

test.describe("layout at 1440 px", () => {
  test.use({
    storageState: MOBILE_ROUTES_STORAGE_STATE_PATH,
    viewport: { width: 1440, height: 900 },
    openFolds: false,
  });

  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium-desktop",
      "desktop-only check",
    );
  });

  test("every card in a grid keeps its column width, the last one too", async ({
    page,
  }) => {
    // A last card alone in its row stays one column wide; a half row is
    // fine. The column width does not depend on the count either, so a
    // lone card is as wide as one of seven.
    const results = await measureCardGrids(page, CARD_GRID_PATHS);
    const seen = new Set<string>();
    const column = new Map<string, number>();
    for (const r of results) {
      seen.add(r.kind);
      const key = `${r.path} ${r.kind} #${r.index + 1}`;
      const first = column.get(key) ?? r.widths[0]!;
      column.set(key, first);
      expect(
        first,
        `${key}: a card spans the whole ${r.grid.toFixed(0)}px grid`,
      ).toBeLessThan(r.grid - 1);
      for (const [i, w] of r.widths.entries()) {
        expect(
          Math.abs(w - first),
          `${key}: with ${r.count}, card ${i + 1} is ${w.toFixed(0)}px, the column ${first.toFixed(0)}px`,
        ).toBeLessThanOrEqual(1);
      }
    }
    expect([...seen].sort()).toEqual(["card-grid", "card-grid-2"]);
  });

  // The check above only measures grids that carry `card-grid`. A grid
  // whose column class is misspelt, or names a utility that no longer
  // exists, carries neither and has no columns at all: its cards stand in
  // one full-width stack. That is how the questionnaire cards looked for
  // months. So this one starts from the layout instead of the class: any
  // grid on these pages holding two or more cards has two or more columns.
  // One test per page, so each page has its own time budget and a failure
  // names the page.
  for (const path of ONE_COLUMN_GRID_PATHS) {
    test(`a grid of cards is never one column wide: ${path}`, async ({
      page,
    }) => {
      const stacked: string[] = [];
      await page.goto(path);
      await settle(page);
      // The cards arrive with the page's data: wait for the title and for
      // every loading placeholder to go before reading the grids once.
      await settleBeforeMeasure(page, page.locator("main h1").first());
      const grids = await page.evaluate(() => {
        const shown = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const isCard = (el: Element) => {
          const slot = el.getAttribute("data-slot") ?? "";
          return (
            slot === "card" ||
            slot.endsWith("-card") ||
            (el.classList.contains("bg-card") &&
              el.classList.contains("border"))
          );
        };
        const main = document.querySelector("main") ?? document.body;
        return [...main.querySelectorAll<HTMLElement>("*")]
          .filter((el) => getComputedStyle(el).display.endsWith("grid"))
          .map((grid) => ({
            grid,
            cards: [...grid.children].filter((k) => shown(k) && isCard(k)),
          }))
          .filter(({ cards }) => cards.length >= 2)
          .map(({ grid, cards }) => ({
            className: grid.className,
            cards: cards.length,
            columns: new Set(
              cards.map((c) => Math.round(c.getBoundingClientRect().left)),
            ).size,
          }));
      });
      for (const g of grids) {
        if (g.columns < 2) {
          stacked.push(
            `${path}: ${g.cards} cards in one column ("${g.className}")`,
          );
        }
      }
      expect(stacked).toEqual([]);
      if (path === "/mental-wellbeing") {
        // Not vacuous: the questionnaires are four cards on every account.
        expect(
          Math.max(0, ...grids.map((g) => g.columns)),
          "/mental-wellbeing: no grid of cards was measured",
        ).toBeGreaterThanOrEqual(2);
      }
    });
  }
});
