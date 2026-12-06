import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "./setup/test";
import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * "Delete all matching" on the measurement list (#1815), against the real
 * server: with the list filtered to one type and three days, the list's menu
 * offers the action, the confirmation names how many readings of which type
 * and source for which dates, and confirming deletes exactly those, leaving a
 * reading outside the filter alone.
 *
 * The readings are body temperatures from a March long past, one year per
 * project, so nothing a fixture seeds or another spec writes matches the
 * filter, and the spec deletes what is left of its own afterwards.
 *
 * Stable data attributes only: `measurement-list-more`,
 * `measurement-delete-matching`, `delete-matching-dialog`,
 * `delete-matching-facts` and `delete-matching-confirm`.
 */

const TYPE = "BODY_TEMPERATURE";

/**
 * Each project writes the same account in parallel, so each takes a year of
 * its own.
 */
const YEAR_BY_PROJECT: Record<string, number> = {
  "chromium-desktop": 2019,
  "chromium-service-worker": 2018,
  "chromium-mobile": 2017,
  "chromium-tablet": 2016,
  "webkit-iphone": 2015,
  "webkit-tablet": 2014,
};

function yearFor(project: string): number {
  return YEAR_BY_PROJECT[project] ?? 2013;
}

async function post(
  request: APIRequestContext,
  baseURL: string,
  measuredAt: string,
) {
  const res = await request.post("/api/measurements", {
    data: { type: TYPE, value: 36.8, unit: "°C", measuredAt },
    headers: { origin: baseURL },
  });
  expect(res.status(), await res.text()).toBeLessThan(300);
}

async function stored(
  request: APIRequestContext,
  year: number,
): Promise<string[]> {
  const res = await request.get(
    `/api/measurements?type=${TYPE}&from=${year}-02-01T00:00:00.000Z&to=${year}-04-01T00:00:00.000Z`,
  );
  expect(res.status()).toBe(200);
  const { data } = (await res.json()) as {
    data: { measurements: Array<{ measuredAt: string }> };
  };
  return data.measurements.map((m) => m.measuredAt).sort();
}

test.describe("delete all matching", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ storageState: STORAGE_STATE_PATH });

  test("deletes exactly what the filters match, after naming it", async ({
    page,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL ?? "http://localhost:3000";
    const year = yearFor(testInfo.project.name);
    const INSIDE = ["01", "02", "03"].map(
      (day) => `${year}-03-${day}T08:00:00.000Z`,
    );
    const OUTSIDE = `${year}-03-10T08:00:00.000Z`;
    const wholeSpring = {
      type: TYPE,
      from: `${year}-02-01T00:00:00.000Z`,
      to: `${year}-04-01T00:00:00.000Z`,
    };
    await page
      .context()
      .addCookies([{ name: "healthlog-locale", value: "en", url: baseURL }]);
    // What a previous run or a retry left.
    const left = (await stored(page.request, year)).length;
    if (left > 0) {
      await page.request.post("/api/measurements/delete-matching", {
        data: { ...wholeSpring, expectedCount: left },
        headers: { origin: baseURL },
      });
    }
    for (const at of [...INSIDE, OUTSIDE])
      await post(page.request, baseURL, at);
    expect(await stored(page.request, year)).toHaveLength(4);

    await page.goto(
      `/measurements?type=${TYPE}&from=${year}-03-01&to=${year}-03-03`,
      { waitUntil: "domcontentloaded" },
    );
    const more = page.locator('[data-slot="measurement-list-more"]');
    await expect(more).toBeVisible();
    await more.click();
    await page.locator('[data-slot="measurement-delete-matching"]').click();

    const dialog = page.locator('[data-slot="delete-matching-dialog"]');
    await expect(dialog).toBeVisible();
    const facts = dialog.locator('[data-slot="delete-matching-facts"]');
    await expect(facts).toBeVisible();
    await expect(dialog.getByRole("heading")).toContainText("3");
    await expect(facts).toContainText(/temperature/i);

    await dialog.getByTestId("delete-matching-confirm").click();
    await expect(dialog).toBeHidden();

    await expect
      .poll(() => stored(page.request, year), { timeout: 10_000 })
      .toEqual([OUTSIDE]);

    // Leave nothing behind.
    await page.request.post("/api/measurements/delete-matching", {
      data: { ...wholeSpring, expectedCount: 1 },
      headers: { origin: baseURL },
    });
  });
});
