import type { Page, Request } from "@playwright/test";

import { expect, test } from "./setup/test";
import { STORAGE_STATE_PATH } from "./setup/global-setup";

/**
 * The cycle page holds still while it loads, saves and pages months.
 *
 *   1. Layout shift: the calendar's loading frame lacked the legend, so the
 *      card grew by three wrapped lines when the read landed and pushed the
 *      wheel below it down (0.02 CLS on a phone, every visit). The calendar
 *      read is held back here so the frame is on screen long enough to shift.
 *   2. A save refetches what a day can change: the calendar, the history, the
 *      insights and the day log. It used to refetch the profile and the
 *      custom-symptom list too, and each answer repainted the page again.
 *   3. A month outside the page's anchored read is fetched before the grid
 *      steps onto it, so its cells do not open blank and fill a beat later.
 *
 * Every cycle read and write is mocked: the assertions are about the page, and
 * no test here touches the shared account's rows.
 */

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function day(date: string, over: Record<string, unknown> = {}) {
  return {
    date,
    phase: "FOLLICULAR",
    isPredictedPeriod: false,
    isFertileWindow: false,
    isPredictedOvulation: false,
    isPeriodLogged: false,
    isCycleStart: false,
    cycleDay: null,
    periodEndable: false,
    flow: null,
    hasSymptoms: false,
    confidence: 1,
    basalBodyTempC: 36.5,
    ovulationTest: null,
    cervicalMucus: null,
    cervixPosition: null,
    cervixFirmness: null,
    cervixOpening: null,
    intermenstrualBleeding: false,
    sexualActivity: false,
    pregnancyTest: null,
    progesteroneTest: null,
    contraceptive: null,
    hasNote: false,
    ...over,
  };
}

/** A calendar body for the requested window: every day logged, a period on
 *  each month's first three days, so any month the grid shows has markers. */
function calendarBody(from: string, to: string) {
  const days: Record<string, unknown>[] = [];
  for (
    let d = new Date(`${from}T12:00:00`);
    ymd(d) <= to;
    d.setDate(d.getDate() + 1)
  ) {
    const n = d.getDate();
    days.push(
      day(ymd(d), n <= 3 ? { isPeriodLogged: true, flow: "MEDIUM" } : {}),
    );
  }
  return {
    data: {
      profile: {
        goal: "GENERAL_HEALTH",
        rawChartMode: false,
        predictionEnabled: true,
        cyclesObserved: 6,
      },
      prediction: null,
      verdict: {
        state: "IN_CYCLE",
        dayOfCycle: 9,
        cycleLength: 28,
        phase: "FOLLICULAR",
        spans: [
          { phase: "MENSTRUAL", fraction: 0.18 },
          { phase: "FOLLICULAR", fraction: 0.32 },
          { phase: "OVULATORY", fraction: 0.1 },
          { phase: "LUTEAL", fraction: 0.4 },
        ],
        cycleStartDate: ymd(new Date(Date.now() - 8 * 86_400_000)),
        overdueDays: null,
        daysUntilNext: null,
        fertileWindow: { start: null, end: null, active: false },
      },
      stillLearning: false,
      days,
      meta: { generatedAt: new Date().toISOString() },
    },
    error: null,
  };
}

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data, error: null }),
});

/** The cycle reads and writes, each GET recorded with its time. */
async function mockCycle(
  page: Page,
  opts: { calendarDelayMs?: number; goal?: string } = {},
) {
  const gets: { at: number; path: string; search: string }[] = [];
  page.on("request", (req: Request) => {
    const url = new URL(req.url());
    if (req.method() === "GET" && url.pathname.startsWith("/api/cycle/")) {
      gets.push({ at: Date.now(), path: url.pathname, search: url.search });
    }
  });

  await page.route("**/api/auth/me", async (route) => {
    const res = await route.fetch();
    const body = await res.json().catch(() => null);
    if (!body?.data) return route.fulfill({ response: res });
    body.data.cycleTrackingEnabled = true;
    if (body.data.modules) body.data.modules.cycle = true;
    return route.fulfill({
      response: res,
      body: JSON.stringify(body),
      headers: { ...res.headers(), "content-type": "application/json" },
    });
  });
  await page.route(/\/api\/cycle\/calendar\?/, async (route) => {
    const url = new URL(route.request().url());
    if (opts.calendarDelayMs) {
      await new Promise((r) => setTimeout(r, opts.calendarDelayMs));
    }
    const body = calendarBody(
      url.searchParams.get("from") ?? "",
      url.searchParams.get("to") ?? "",
    );
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
  await page.route("**/api/cycle/profile", (route) =>
    route.fulfill(
      json({
        goal: opts.goal ?? "GENERAL_HEALTH",
        cycleTrackingEnabled: true,
        secondarySymptom: "MUCUS",
        rawChartMode: false,
        predictionEnabled: true,
        discreetNotifications: false,
        sensitiveCategoryEncryption: false,
        typicalCycleLength: 28,
        typicalPeriodLength: 5,
        lutealPhaseLength: 14,
        updatedAt: new Date().toISOString(),
        pregnancy: {
          storedState: null,
          state: null,
          startDate: null,
          dueDate: null,
          deliveryDate: null,
          postpartumWeeks: 0,
          gestationalWeeks: null,
          gestationalDays: null,
          postpartumWeek: null,
          postpartumEndsOn: null,
          predictionsPaused: false,
        },
      }),
    ),
  );
  await page.route(/\/api\/cycle\/cycles\?/, (route) =>
    route.fulfill(
      json({
        cycles: [],
        stats: {
          avgLengthDays: null,
          lengthVariabilityDays: null,
          avgPeriodLengthDays: null,
          regularity: "LEARNING",
        },
      }),
    ),
  );
  await page.route("**/api/cycle/insights", (route) =>
    route.fulfill(json({ rows: [], headline: null, symptomPatterns: [] })),
  );
  await page.route("**/api/cycle/symptoms/custom", (route) =>
    route.fulfill(json({ symptoms: [] })),
  );
  await page.route(/\/api\/cycle\/day-logs(\?|$)/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ ...json({ id: "e2e-day" }), status: 201 })
      : route.fulfill(json(null)),
  );
  return gets;
}

test.describe("cycle page holds still", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("loading the page shifts nothing once the reads land", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __cls: number };
      w.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<
          PerformanceEntry & { value: number; hadRecentInput: boolean }
        >) {
          if (!entry.hadRecentInput) w.__cls += entry.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await mockCycle(page, { calendarDelayMs: 800 });
    await page.goto("/cycle");
    await expect(
      page.locator('[data-slot="cycle-calendar-skeleton"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-slot="cycle-calendar"] [data-flow-level]').first(),
    ).toBeVisible();
    await page.waitForTimeout(1000);
    const cls = await page.evaluate(
      () => (window as unknown as { __cls: number }).__cls,
    );
    // The shell's own settling stays far below this; the missing legend alone
    // was 0.02 on a phone.
    expect(cls).toBeLessThan(0.005);
  });

  test("a save refetches only the reads a day can change", async ({ page }) => {
    const gets = await mockCycle(page);
    await page.goto("/cycle");
    await expect(
      page.locator('[data-slot="cycle-calendar"] [data-flow-level]').first(),
    ).toBeVisible();
    await page.waitForLoadState("networkidle");

    await page
      .locator('[data-slot="cycle-calendar"] button[aria-current="date"]')
      .click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    const note = sheet.locator("textarea").first();
    if (!(await note.isVisible())) {
      await sheet.getByRole("button", { name: /^note/i }).first().click();
    }
    await note.fill("e2e note");

    const saved = page.waitForRequest(
      (req) =>
        req.method() === "POST" &&
        new URL(req.url()).pathname === "/api/cycle/day-logs",
    );
    await sheet.getByRole("button", { name: /^save$/i }).click();
    await saved;
    const savedAt = Date.now();
    await expect(sheet).toBeHidden();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);

    const after = gets.filter((g) => g.at >= savedAt - 50).map((g) => g.path);
    expect(after).not.toContain("/api/cycle/profile");
    expect(after).not.toContain("/api/cycle/symptoms/custom");
    // Calendar, history, insights and the day log, once each at most.
    expect(after.length).toBeLessThanOrEqual(4);
  });

  test("a month outside the anchored read is fetched before the grid steps onto it", async ({
    page,
  }) => {
    const gets = await mockCycle(page);
    await page.goto("/cycle");
    await expect(
      page.locator('[data-slot="cycle-calendar"] [data-flow-level]').first(),
    ).toBeVisible();
    await page.waitForLoadState("networkidle");

    const anchor = gets.find((g) => g.path === "/api/cycle/calendar");
    expect(anchor).toBeDefined();
    const anchorFrom = new URLSearchParams(anchor!.search).get("from")!;

    // Step back until the visible month starts before the anchor, then once
    // more: each such month must have been requested before its step.
    const prev = page.getByRole("button", { name: /previous month/i });
    const month = new Date();
    month.setDate(1);
    let outside = 0;
    for (let step = 0; step < 6 && outside < 2; step++) {
      month.setMonth(month.getMonth() - 1);
      const from = ymd(month);
      const clickedAt = Date.now();
      await prev.click();
      if (from >= anchorFrom) continue;
      outside++;
      const read = gets.find(
        (g) =>
          g.path === "/api/cycle/calendar" &&
          new URLSearchParams(g.search).get("from") === from,
      );
      expect(read, `month ${from} was read`).toBeDefined();
      expect(read!.at, `month ${from} was read ahead`).toBeLessThan(clickedAt);
      await expect(
        page.locator(
          `[data-slot="cycle-calendar"] [data-date="${from}"][data-flow-level]`,
        ),
      ).toBeVisible();
      await page.waitForLoadState("networkidle");
    }
    expect(outside).toBe(2);
  });
});

test.describe("cycle page at 390 px", () => {
  test.use({
    storageState: STORAGE_STATE_PATH,
    viewport: { width: 390, height: 844 },
  });

  test("the reminder rows keep their text beside a long button", async ({
    page,
  }) => {
    await mockCycle(page, { goal: "TRYING_TO_CONCEIVE" });
    await page.goto("/cycle?tab=settings");
    const links = page
      .getByRole("tabpanel")
      .locator('a[href^="/settings/notifications"]');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) {
      const row = link.locator("..");
      // The longest label of the eleven languages (German).
      await link.evaluate((el) => {
        el.textContent = "Benachrichtigungseinstellungen";
      });
      const text = (await row
        .locator("p")
        .first()
        .locator("..")
        .boundingBox())!;
      const action = (await link.boundingBox())!;
      const under = action.y >= text.y + text.height;
      const beside = text.width >= 191 && action.x >= text.x + text.width;
      expect(under || beside, JSON.stringify({ text, action })).toBe(true);
    }
  });

  test("the day marker lies inside the ring's drawing", async ({ page }) => {
    await mockCycle(page);
    await page.goto("/cycle");
    const ring = page.locator('[data-slot="cycle-ring"]').first();
    const svg = (await ring.locator("svg").boundingBox())!;
    const marker = (await ring.locator("circle").last().boundingBox())!;
    expect(marker.x).toBeGreaterThan(svg.x);
    expect(marker.x + marker.width).toBeLessThan(svg.x + svg.width);
  });
});
