/**
 * The seizure diary (#1368), proven end to end.
 *
 * Every assertion is addressed to a stable `data-slot` / `data-*` attribute,
 * never to viewport text: the copy is i18n-driven.
 *
 *   1. Quick log: start, stop, and the seizure is in the list and the count.
 *   2. The timer survives a reload: it stores its start, not a tick.
 *   3. Module off: the direct visit meets the module notice, not the diary.
 *   4. a11y: axe over the diary and the details sheet, serious/critical only.
 *   5. A link to a seizure older than the diary's period opens it, and the
 *      edit lands.
 *   6. A seizure recorded after another period was chosen is in that
 *      period's list: the period's end is open, not the moment of the choice.
 *
 * The flows mutate the one seeded account, so this file runs in a single
 * project (see `playwright.config.ts`) and serially, and clears its own rows
 * before each test.
 */
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import {
  insertSeizure,
  resetSeizures,
  seizureCount,
  setSeizuresModule,
} from "./setup/seizure-fixture";
import { expect, test } from "./setup/test";

test.beforeEach(async ({ page }) => {
  await resetSeizures();
  await setSeizuresModule(true);
  // The timer lives in the browser; a previous test's start must not carry.
  // An init script runs on every load, the reload under test included, so it
  // clears once per tab: the marker survives a reload, a new test's tab
  // starts without it.
  await page.addInitScript(() => {
    try {
      if (window.sessionStorage.getItem("e2e:seizure-timer-cleared")) return;
      window.sessionStorage.setItem("e2e:seizure-timer-cleared", "1");
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith("healthlog:seizure-timer:")) {
          window.localStorage.removeItem(key);
        }
      }
    } catch {
      // storage unavailable: nothing to clear
    }
  });
});

// The fixture owns the seeded e2e user's seizures, so the browser signs in
// as that same user.
test.use({ storageState: STORAGE_STATE_PATH });

test.describe.configure({ mode: "serial" });

test.describe("seizure diary", () => {
  test("a timed seizure lands in the list and the count", async ({ page }) => {
    await page.goto("/seizures");
    await page.locator('[data-slot="seizure-start"]').click();
    await expect(page.locator('[data-slot="seizure-stop"]')).toBeVisible();
    await page.locator('[data-slot="seizure-stop"]').click();

    await expect(page.locator('[data-slot="seizure-add-details"]')).toBeVisible(
      { timeout: 15_000 },
    );
    await expect(page.locator("[data-seizure-id]")).toHaveCount(1);
    await expect(page.locator('[data-figure="recorded"] dd')).toHaveText("1");
  });

  test("a seizure recorded after choosing a period lands in its list", async ({
    page,
  }) => {
    await page.goto("/seizures");
    await page.locator('[data-slot="seizure-range-30"]').click();
    await expect(page.locator('[data-slot="seizure-start"]')).toBeVisible({
      timeout: 15_000,
    });
    // The seizure starts after the choice, so a period that ended at the
    // choice would leave it out.
    await page.waitForTimeout(1_100);
    await page.locator('[data-slot="seizure-start"]').click();
    await expect(page.locator('[data-slot="seizure-stop"]')).toBeVisible();
    await page.locator('[data-slot="seizure-stop"]').click();

    await expect(page.locator('[data-slot="seizure-add-details"]')).toBeVisible(
      { timeout: 15_000 },
    );
    await expect(page.locator("[data-seizure-id]")).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(page.locator('[data-figure="recorded"] dd')).toHaveText("1");
  });

  test("the running timer survives a reload", async ({ page }) => {
    await page.goto("/seizures");
    await page.locator('[data-slot="seizure-start"]').click();
    await expect(page.locator('[data-slot="seizure-stop"]')).toBeVisible();

    await page.waitForTimeout(1_200);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-slot="seizure-stop"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[data-slot="seizure-elapsed"]')).not.toHaveText(
      "0:00",
    );
  });

  test("the module switched off closes the page", async ({ page }) => {
    await setSeizuresModule(false);
    await page.goto("/seizures");
    // The shared module gate answers the direct visit with its notice, the
    // way every opt-in module does, and the diary never mounts.
    await expect(
      page.locator(
        '[data-slot="module-disabled-notice"][data-module="seizures"]',
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-slot="seizure-quick-log"]')).toHaveCount(
      0,
    );
  });

  test("a link to a seizure 200 days old opens it for editing", async ({
    page,
  }) => {
    const id = await insertSeizure(200);
    await page.goto(`/seizures?event=${id}`);
    // Not in the default 90 days the list reads; the link reads it on its own.
    await expect(page.locator(`[data-seizure-id="${id}"]`)).toHaveCount(0);
    const count = page.locator("#seizure-count");
    await expect(count).toBeVisible({ timeout: 15_000 });
    await count.fill("3");
    await page.locator('[data-slot="seizure-sheet-save"]').click();
    await expect(count).toHaveCount(0, { timeout: 15_000 });
    await expect.poll(() => seizureCount(id)).toBe(3);

    // The list's widest period reaches it too.
    await page.locator('[data-slot="seizure-range-1095"]').click();
    await expect(page.locator(`[data-seizure-id="${id}"]`)).toBeVisible({
      timeout: 15_000,
    });
  });

  test("the diary and the details sheet carry no serious accessibility violations", async ({
    page,
  }) => {
    await page.goto("/seizures");
    await expect(page.locator('[data-slot="seizure-quick-log"]')).toBeVisible({
      timeout: 15_000,
    });
    await expectNoSeriousAxe(page);

    await page.getByRole("button", { name: /record a seizure/i }).click();
    await expect(
      page.locator('[data-slot="seizure-sheet-save"]'),
    ).toBeVisible();
    await expectNoSeriousAxe(page);
  });
});

async function waitForAnimationsSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.all(
      document.getAnimations().map((a) => a.finished.catch(() => undefined)),
    );
  });
}

/** Fail only on serious/critical WCAG violations, the suite's a11y floor. */
async function expectNoSeriousAxe(page: Page): Promise<void> {
  await waitForAnimationsSettled(page);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    blocking.map((v) => v.id),
    "serious/critical accessibility violations",
  ).toEqual([]);
}
