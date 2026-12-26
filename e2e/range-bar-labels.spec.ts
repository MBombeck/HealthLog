import type { Page } from "@playwright/test";

import { expect, test } from "./setup/test";
import { MOBILE_ROUTES_STORAGE_STATE_PATH } from "./setup/global-setup";
import { settleForOverflowMeasurement } from "./utils/horizontal-overflow";

/**
 * The bounds under a range bar stay apart and inside the bar.
 *
 * They stand centred under their bounds, and a narrow band (blood pressure,
 * 120 to 129 on a scale from 104 to 155) puts the two closer together than
 * they are wide. The bands and units here are served to this page only, on
 * the account's own answers, so each case is a band narrower than its labels;
 * the last test holds a wide band to its old places.
 */

const WIDTHS = [320, 360, 390, 768, 1024, 1440] as const;
const LOCALES = ["de", "ru", "pl"] as const;
const GAP = 4;

type Range = { min: number; max: number };

async function serveBloodPressure(page: Page, sys: Range, dia: Range) {
  await page.route("**/api/insights/targets", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      data: {
        targets: Array<Record<string, unknown> & { type: string }>;
        bpDiastolic: unknown;
      };
    };
    const target = {
      type: "BLOOD_PRESSURE",
      label: "Blood pressure",
      current: 133,
      average30: 133,
      unit: "mmHg",
      range: sys,
      classification: null,
      source: "ESH 2023",
      daysInRange7d: 5,
      daysLogged7d: 7,
      daysInRange30d: 20,
      daysLogged30d: 30,
      insufficientData: false,
      consistency7d: null,
    };
    body.data.targets = [
      target,
      ...body.data.targets.filter((t) => t.type !== target.type),
    ];
    body.data.bpDiastolic = { current: 83, average30: 83, range: dia };
    await route.fulfill({ response, json: body });
  });
}

/** Every marker on the list gets a two-sided band and this unit. */
async function serveLabs(page: Page, unit: string, range: Range) {
  await page.route("**/api/labs/overview", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      data: { markers: Array<{ latest: Record<string, unknown> }> };
    };
    for (const marker of body.data.markers) {
      Object.assign(marker.latest, {
        value: range.max + 1,
        valueText: null,
        unit,
        referenceLow: range.min,
        referenceHigh: range.max,
      });
    }
    await route.fulfill({ response, json: body });
  });
}

/** Both labels of every visible bar, measured against the bar they stand under. */
async function labelRows(page: Page) {
  return page.locator('[data-slot="target-range-bar"]').evaluateAll((bars) =>
    bars
      .filter((bar) => bar.getBoundingClientRect().width > 0)
      .map((bar) => {
        const frame = bar.getBoundingClientRect();
        return {
          width: frame.width,
          labels: [...bar.lastElementChild!.children]
            .filter((el) => el.textContent)
            .map((el) => {
              const r = el.getBoundingClientRect();
              return {
                text: el.textContent!,
                left: r.left - frame.left,
                right: r.right - frame.left,
              };
            }),
        };
      }),
  );
}

async function expectLabelsApart(page: Page, where: string, bars: number) {
  const rows = await labelRows(page);
  expect(rows.length, `${where}: range bars`).toBeGreaterThanOrEqual(bars);
  for (const { width, labels } of rows) {
    expect(labels, `${where}: both bounds are printed`).toHaveLength(2);
    const [low, high] = labels as [(typeof labels)[0], (typeof labels)[0]];
    const pair = `${where}: "${low.text}" and "${high.text}"`;
    expect(high.left - low.right, `${pair} apart`).toBeGreaterThanOrEqual(GAP);
    expect(low.left, `${pair} start in the bar`).toBeGreaterThanOrEqual(-1);
    expect(high.right, `${pair} end in the bar`).toBeLessThanOrEqual(width + 1);
  }
}

test.describe("range bar labels", () => {
  test.use({ storageState: MOBILE_ROUTES_STORAGE_STATE_PATH });

  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium-desktop",
      "sets its own widths, one project is enough",
    );
  });

  async function setLocale(page: Page, baseURL: string, locale: string) {
    await page
      .context()
      .addCookies([{ name: "healthlog-locale", value: locale, url: baseURL }]);
  }

  for (const locale of LOCALES) {
    test(`stay apart under a narrow band (${locale})`, async ({
      page,
      baseURL,
    }) => {
      test.slow();
      await setLocale(page, baseURL!, locale);
      await serveBloodPressure(
        page,
        { min: 120, max: 129 },
        { min: 70, max: 79 },
      );
      await page.goto("/insights/blood-pressure", {
        waitUntil: "domcontentloaded",
      });
      await expect(
        page.locator('[data-slot="metric-target-summary"]'),
      ).toBeVisible({ timeout: 30_000 });
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await settleForOverflowMeasurement(page);
        await expectLabelsApart(page, `blood pressure at ${width}px`, 2);
      }

      // The lab bar is 12 rem wide, and its units are the long ones.
      for (const [unit, range] of [
        ["mL/min/1.73m²", { min: 60, max: 120 }],
        ["mmol/mol Kreatinin", { min: 1234.5, max: 1260.25 }],
      ] as const) {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await serveLabs(page, unit, range);
        await page.goto("/labs", { waitUntil: "domcontentloaded" });
        await expect(
          page.locator('[data-slot="lab-list-analyte"]').first(),
        ).toBeVisible({ timeout: 30_000 });
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 900 });
          await settleForOverflowMeasurement(page);
          await expectLabelsApart(page, `labs in ${unit} at ${width}px`, 1);
        }
      }
    });
  }

  test("stay centred under their bounds when the band has room", async ({
    page,
    baseURL,
  }) => {
    await setLocale(page, baseURL!, "de");
    await serveBloodPressure(
      page,
      { min: 95, max: 129 },
      { min: 65, max: 100 },
    );
    await page.goto("/insights/blood-pressure", {
      waitUntil: "domcontentloaded",
    });
    await expect(
      page.locator('[data-slot="metric-target-summary"]'),
    ).toBeVisible({ timeout: 30_000 });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await settleForOverflowMeasurement(page);
      const off = await page
        .locator('[data-slot="target-range-bar"]')
        .evaluateAll((bars) =>
          bars.flatMap((bar) => {
            const band = bar
              .querySelector('[class*="bg-success"]')!
              .getBoundingClientRect();
            const labels = [...bar.lastElementChild!.children].filter(
              (el) => el.textContent,
            );
            return [band.left, band.right].map((bound, i) => {
              const r = labels[i]!.getBoundingClientRect();
              return Math.abs((r.left + r.right) / 2 - bound);
            });
          }),
        );
      expect(off).toHaveLength(4);
      expect(Math.max(...off), `at ${width}px`).toBeLessThanOrEqual(2);
    }
  });
});
