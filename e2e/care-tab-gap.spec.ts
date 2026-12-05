/**
 * Checkups: every view of `/care` starts its content the same distance below
 * the view switch, and that distance is the page's section gap, the one
 * `/medications` keeps between its header and its first content.
 *
 * The header is the page's, not the view's: one title, the wrench and "Add"
 * stand in the same boxes on all four tabs, and nothing above the view switch
 * moves on a switch, in any frame. Each view used to bring its own header (a
 * 44 px button, a 36 px one or none, three titles), drawn by code that loads
 * on first show, so the strip moved by up to 12 px and the header blinked.
 *
 * The measure is geometric and taken on stable `data-slot`s, so it holds in
 * both projects. The last test walks the two taps from the page to each
 * setting its wrench page names.
 */
import type { Page } from "@playwright/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";

const TABS = ["vorsorge", "visits", "procedures", "body-sites"] as const;

/** Top of the first painted box at or below `anchorBottom` inside `root`. */
async function gapBelow(
  page: Page,
  anchorSelector: string,
  rootSelector: string,
): Promise<number> {
  return page.evaluate(
    ([anchorSel, rootSel]) => {
      const anchor = document.querySelector(anchorSel);
      const root = document.querySelector(rootSel);
      if (!anchor || !root) return Number.NaN;
      const bottom = anchor.getBoundingClientRect().bottom;
      let top = Number.POSITIVE_INFINITY;
      for (const el of root.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.position === "fixed") continue;
        if (r.top < bottom - 0.5) continue;
        top = Math.min(top, r.top);
      }
      return top - bottom;
    },
    [anchorSelector, rootSelector] as const,
  );
}

async function settle(page: Page) {
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0, {
    timeout: 15_000,
  });
}

test.describe("care tab gap", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("every view starts at the page's section gap below the view switch", async ({
    page,
  }) => {
    await page.goto("/medications");
    await expect(page.locator('[data-slot="page-header-row"]')).toBeVisible();
    await settle(page);
    // The header's own box is the parent of its row; its next painted
    // sibling is the first content.
    const medications = await page.evaluate(() => {
      const header = document.querySelector(
        '[data-slot="page-header-row"]',
      )?.parentElement;
      if (!header?.parentElement) return Number.NaN;
      const bottom = header.getBoundingClientRect().bottom;
      for (const el of header.parentElement.children) {
        if (el === header) continue;
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.top >= bottom - 0.5) return r.top - bottom;
      }
      return Number.NaN;
    });
    expect(medications).toBeGreaterThan(0);

    await page.goto("/care");
    const gaps: Record<string, number> = {};
    const heads: Record<string, { title: number; row: number }> = {};
    for (const tab of TABS) {
      await page.getByTestId(`checkups-tab-${tab}`).click();
      await expect(page.getByTestId(`checkups-tab-${tab}`)).toHaveAttribute(
        "data-state",
        "active",
      );
      // The visits, procedure and body-site views load their code on first
      // show and draw nothing until it arrives, so no skeleton marks the
      // wait: wait for the view's first painted box, then for its data.
      const measure = () =>
        gapBelow(
          page,
          `[data-testid="checkups-tab-${tab}"]`,
          '[data-slot="tabs-content"][data-state="active"]',
        );
      await expect
        .poll(measure, { timeout: 15_000 })
        .toBeLessThan(Number.POSITIVE_INFINITY);
      await settle(page);
      gaps[tab] = await measure();
      heads[tab] = await page.evaluate(() => {
        const row = document.querySelector(
          'main [data-slot="page-header-row"]',
        );
        return {
          title: row?.querySelector("h1")?.getBoundingClientRect().height ?? 0,
          row: row?.getBoundingClientRect().height ?? 0,
        };
      });
    }
    for (const tab of TABS) {
      if (Math.abs(heads[tab].title - heads.vorsorge.title) > 1) continue;
      expect(
        Math.abs(heads[tab].row - heads.vorsorge.row),
        `${tab} header row ${heads[tab].row} px, vorsorge ${heads.vorsorge.row} px`,
      ).toBeLessThanOrEqual(1);
    }
    for (const tab of TABS) {
      expect(
        Math.abs(gaps[tab] - medications),
        `${tab}: ${gaps[tab]} px, /medications: ${medications} px`,
      ).toBeLessThanOrEqual(1);
    }
  });

  test("nothing above the view switch moves on a tab switch", async ({
    page,
  }) => {
    await page.goto("/care");
    await expect(page.getByTestId("checkups-tab-vorsorge")).toHaveAttribute(
      "data-state",
      "active",
    );
    await settle(page);

    // Every box above the strip, and the strip's own, read on each DOM
    // change and each frame from the tap until the view has settled, so a
    // header that jumps for one frame while a tab's code loads is caught.
    await page.evaluate(() => {
      const main = document.querySelector("main");
      if (!main) throw new Error("no main");
      const box = (el: Element | null | undefined) => {
        if (!el) return "absent";
        const r = el.getBoundingClientRect();
        return [r.left, r.top, r.width, r.height]
          .map((n) => Math.round(n * 2) / 2)
          .join(",");
      };
      const read = () => {
        const row = main.querySelector('[data-slot="page-header-row"]');
        return {
          title: row?.querySelector("h1")?.textContent ?? "absent",
          h1: box(row?.querySelector("h1")),
          row: box(row),
          wrench: box(
            row?.querySelector('a[href="/settings/layout/checkups"]'),
          ),
          add: box(row?.querySelector('[data-slot="care-add"]')),
          strip: box(main.querySelector('[data-slot="tabs-list"]')),
          scrollY: String(window.scrollY),
        };
      };
      const seen: Record<string, Set<string>> = {};
      const sample = () => {
        for (const [key, value] of Object.entries(read())) {
          (seen[key] ??= new Set()).add(value);
        }
      };
      sample();
      new MutationObserver(sample).observe(main, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const frame = () => {
        sample();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      (window as unknown as { __careHeader: () => unknown }).__careHeader =
        () =>
          Object.fromEntries(
            Object.entries(seen).map(([key, values]) => [key, [...values]]),
          );
    });

    for (const tab of [...TABS.slice(1), TABS[0]]) {
      await page.getByTestId(`checkups-tab-${tab}`).click();
      await expect(page.getByTestId(`checkups-tab-${tab}`)).toHaveAttribute(
        "data-state",
        "active",
      );
      // A panel is never empty: the placeholder holds it until the code is
      // there.
      await expect(
        page.locator('[data-slot="tabs-content"][data-state="active"] > *'),
      ).not.toHaveCount(0);
      await settle(page);
    }

    const seen = (await page.evaluate(() =>
      (window as unknown as { __careHeader: () => unknown }).__careHeader(),
    )) as Record<string, string[]>;
    expect(Object.keys(seen).sort()).toEqual(
      ["add", "h1", "row", "scrollY", "strip", "title", "wrench"].sort(),
    );
    for (const [key, values] of Object.entries(seen)) {
      expect(values, `${key} took ${values.length} values`).toHaveLength(1);
      expect(values[0], `${key} is on the page`).not.toBe("absent");
    }
  });

  test("the address book stands in the page foot, and an empty series list shows nothing", async ({
    page,
  }) => {
    await page.goto("/care?view=visits");
    await expect(page.getByTestId("checkups-tab-visits")).toHaveAttribute(
      "data-state",
      "active",
    );
    await settle(page);
    const foot = page.locator('[data-slot="page-foot"]');
    await expect(foot.locator('a[href="/care/practitioners"]')).toHaveCount(1);
    await expect(
      page.locator(
        '[data-slot="page-header-row"] a[href="/care/practitioners"]',
      ),
    ).toHaveCount(0);
    // A heading stands over rows or not at all.
    const series = page.locator('[data-slot="treatment-series-list"]');
    if ((await series.count()) > 0) {
      await expect(
        series.locator('[data-slot="treatment-series-card"]'),
      ).not.toHaveCount(0);
    }
    // "Add" is a menu here, because this tab adds two things.
    await page.locator('[data-slot="care-add"]').click();
    await expect(page.locator('[data-slot="care-add-visit"]')).toBeVisible();
    await expect(page.locator('[data-slot="care-add-series"]')).toBeVisible();
  });

  test("the wrench page leads to the reminders, the screening hints and the care calendar", async ({
    page,
  }) => {
    await page.goto("/care");
    // No second row of buttons under the view switch.
    await expect(page.locator('[data-slot="context-links"]')).toHaveCount(0);
    await page.locator('main a[href="/settings/layout/checkups"]').click();
    await expect(page).toHaveURL(/\/settings\/layout\/checkups$/);
    for (const href of [
      "/settings/notifications#vorsorge-reminders",
      "/settings/anamnesis#screening-hints",
      "/settings/health-record#calendar",
    ]) {
      await expect(
        page.locator(`[data-slot="list-item-action"][href="${href}"]`),
      ).toHaveCount(1);
    }
  });
});
