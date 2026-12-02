/**
 * "Log past doses", end to end: a daily medication with a week behind it and
 * nothing logged, the range sheet opened from the medication's menu, the
 * preview listing one open dose per past day, the confirm, and the server
 * then answering that nothing in the range is open any more.
 *
 * The spec writes rows, so it creates its own medication under a name of its
 * own, ages it by a week (a medication created a second ago expects no past
 * dose) and deletes it again. Addressed by `data-slot`, never by copy.
 */
import type { Page } from "@playwright/test";
import pg from "pg";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";

interface ApiResult<T> {
  status: number;
  data: T | null;
}

/** Call the API from the page, with the session the browser holds. */
async function api<T>(
  page: Page,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const raw = await res.text();
      const envelope = raw ? (JSON.parse(raw) as { data: unknown }) : null;
      return { status: res.status, data: (envelope?.data ?? null) as never };
    },
    { method, path, body },
  );
}

/**
 * Today, the sheet's default start (six days back) and the medication's
 * start (eight days back), as local `YYYY-MM-DD` in the browser's clock.
 */
async function localDays(page: Page) {
  return page.evaluate(() => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const key = (d: Date) =>
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const now = new Date();
    const weekAgo = new Date(now);
    weekAgo.setDate(weekAgo.getDate() - 8);
    const sheetFrom = new Date(now);
    sheetFrom.setDate(sheetFrom.getDate() - 6);
    return {
      today: key(now),
      sheetFrom: key(sheetFrom),
      started: key(weekAgo),
      createdAt: weekAgo.toISOString(),
    };
  });
}

/** Move the row's creation and course start a week back. */
async function ageMedication(
  id: string,
  stamps: { createdAt: string; started: string },
) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("[medication-backfill] DATABASE_URL is not set");
  const db = new pg.Pool({ connectionString: url });
  try {
    await db.query(
      "UPDATE medications SET created_at = $1::timestamptz, starts_on = $2::date WHERE id = $3",
      [stamps.createdAt, stamps.started, id],
    );
  } finally {
    await db.end();
  }
}

test.describe("log past doses", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("records the open doses of the last week from the menu", async ({
    page,
  }) => {
    await page.goto("/profile");
    await expect(page.locator("#main-content")).toBeVisible({
      timeout: 15_000,
    });
    const days = await localDays(page);
    const created = await api<{ id: string }>(
      page,
      "POST",
      "/api/medications",
      {
        name: `E2E Backfill ${Date.now()}`,
        dose: "1",
        startsOn: days.started,
        schedules: [
          {
            windowStart: "00:00",
            windowEnd: "00:00",
            timesOfDay: ["00:00"],
            rrule: "FREQ=DAILY",
          },
        ],
      },
    );
    expect(created.status).toBe(201);
    const id = created.data!.id;

    try {
      await ageMedication(id, days);
      // An ordinary write flushes the server's memoised medication reads.
      expect(
        (await api(page, "PUT", `/api/medications/${id}`, { dose: "1" }))
          .status,
      ).toBe(200);

      await page.goto(`/medications/${id}`);
      await page.locator('[data-slot="medication-detail-menu"]').click();
      await page
        .locator('[data-slot="medication-detail-menu-backfill"]')
        .click();

      const sheet = page.locator('[data-slot="backfill-sheet"]');
      await expect(sheet).toBeVisible();
      const rows = sheet.locator('[data-slot="backfill-days"] > li');
      // The last seven days, today's dose included: one row each. The dose
      // sits at midnight because a dose not yet due is not open: at 00:05 the
      // spec saw six rows whenever it ran in the first minutes of the day.
      await expect(rows).toHaveCount(7, { timeout: 15_000 });

      await page.locator('[data-slot="backfill-confirm"]').click();
      await expect(sheet).toBeHidden({ timeout: 15_000 });

      // The sheet's own range: the last seven days.
      const from = days.sheetFrom;
      const after = await api<{ count: number }>(
        page,
        "GET",
        `/api/medications/${id}/intake/backfill?from=${from}&to=${days.today}`,
      );
      expect(after.status).toBe(200);
      expect(after.data!.count).toBe(0);
    } finally {
      await api(page, "DELETE", `/api/medications/${id}`);
    }
  });
});
