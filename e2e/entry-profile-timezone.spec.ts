/**
 * A dose logged on a device in another zone than the profile (#2279).
 *
 * The browser runs in New York, the profile in the suite's Berlin default.
 * The person types the time the plan names, and the dose has to land on that
 * plan's slot and be shown at the time that was typed. Read by the browser's
 * clock it landed six hours later and was filed as an extra dose.
 *
 * The spec creates its own medication and deletes it again. The medication is
 * added today for a course that began two days ago, so the logged slot also
 * lies before the medication existed: the form still has to offer it.
 */
import type { Page } from "@playwright/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";

const PROFILE_ZONE = "Europe/Berlin";

async function api<T>(
  page: Page,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T | null }> {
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

/** A calendar date (`yyyy-MM-dd`) on the profile's calendar. */
function profileDay(at: Date): string {
  return at.toLocaleDateString("en-CA", { timeZone: PROFILE_ZONE });
}

test.describe("a time typed on a device in another zone", () => {
  test.use({
    storageState: STORAGE_STATE_PATH,
    timezoneId: "America/New_York",
  });

  test("counts a past dose for the slot its typed time names", async ({
    page,
  }) => {
    await page.goto("/profile");
    await expect(page.locator("#main-content")).toBeVisible({
      timeout: 15_000,
    });
    const me = await api<{ timezone: string }>(page, "GET", "/api/auth/me");
    expect(me.data!.timezone).toBe(PROFILE_ZONE);

    // Two days back: past on both calendars whatever the hour.
    const day = profileDay(new Date(Date.now() - 2 * 86_400_000));
    const created = await api<{ id: string }>(
      page,
      "POST",
      "/api/medications",
      {
        name: `E2E Zone ${Date.now()}`,
        dose: "1",
        startsOn: day,
        schedules: [
          {
            windowStart: "08:00",
            windowEnd: "08:00",
            timesOfDay: ["08:00"],
            rrule: "FREQ=DAILY",
          },
        ],
      },
    );
    expect(created.status).toBe(201);
    const id = created.data!.id;

    try {
      await page.goto(`/medications/${id}?tab=history`);
      await page.locator('[data-slot="ledger-add"]').click();
      const form = page.locator('[data-slot="intake-form"]');
      await expect(form).toBeVisible({ timeout: 15_000 });
      await expect(
        form.locator('[data-slot="date-time-field-zone"]'),
      ).toContainText("Berlin");

      const date = form.locator('[data-slot="date-field"] input[type="text"]');
      await date.fill(day);
      await date.press("Enter");
      const time = form.locator('[data-slot="time-field"] input[type="text"]');
      await time.fill("08:00");
      await time.press("Enter");
      await expect(
        form.locator('[data-slot="intake-form-counts-for"]'),
      ).toHaveAttribute("data-kind", "slot", { timeout: 15_000 });
      await page.locator('[data-slot="ledger-add-submit"]').click();
      await expect(form).toBeHidden({ timeout: 15_000 });

      const ledger = await api<{
        rows: Array<{
          kind: string;
          at: string;
          timeOfDay: string | null;
          intake: { takenAt: string | null } | null;
        }>;
      }>(page, "GET", `/api/medications/${id}/dose-history`);
      const taken = ledger.data!.rows.filter((row) => row.intake?.takenAt);
      expect(taken).toHaveLength(1);
      expect(taken[0]).toMatchObject({ kind: "slot", timeOfDay: "08:00" });
      expect(taken[0]!.intake!.takenAt).toBe(taken[0]!.at);
      expect(profileDay(new Date(taken[0]!.at))).toBe(day);
    } finally {
      await api(page, "DELETE", `/api/medications/${id}`);
    }
  });
});
