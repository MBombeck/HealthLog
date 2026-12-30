/**
 * "Recommended for you" on the checkups page, in one round: a recommendation
 * is listed, its plus opens the create sheet filled in, and once the reminder
 * is saved the row is gone. The sheet loads with its first open, so this is
 * also the proof that its code arrives in the production build.
 */
import type { APIRequestContext } from "@playwright/test";

import { STORAGE_STATE_PATH } from "./setup/global-setup";
import { expect, test } from "./setup/test";

/** Asked of every adult up to 79, so the seeded account always has it. */
const ID = "hepatitis_c";

/** The account is shared: take back what an earlier run left behind. */
async function removeReminders(request: APIRequestContext, label: string) {
  const res = await request.get("/api/measurement-reminders");
  expect(res.ok()).toBe(true);
  const { data } = (await res.json()) as {
    data: Array<{ id: string; label: string }>;
  };
  for (const reminder of data.filter((r) => r.label === label)) {
    const gone = await request.delete(
      `/api/measurement-reminders/${reminder.id}`,
    );
    expect(gone.ok()).toBe(true);
  }
}

test.describe("recommended check-ups", () => {
  test.use({ storageState: STORAGE_STATE_PATH });

  test("a recommendation becomes a reminder and leaves the list", async ({
    page,
    request,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium-desktop",
      "one account, one writer",
    );
    const name = "Hepatitis C test";
    await removeReminders(request, name);
    try {
      await page.goto("/care");
      const block = page.locator('[data-slot="recommended-checkups"]');
      const row = block.locator(`[data-recommendation="${ID}"]`);
      await expect(row).toBeVisible();

      await row.locator('[data-slot="recommendation-add"]').click();
      const sheet = page.getByRole("dialog");
      await expect(sheet.locator("#vorsorge-label")).toHaveValue(name);
      await expect(sheet.locator("#vorsorge-interval")).toHaveValue("once");

      await sheet.locator('[data-slot="reminder-save"]').click();
      await expect(sheet).toHaveCount(0);
      await expect(row).toHaveCount(0);
      // The other recommendations stay.
      await expect(block).toBeVisible();
    } finally {
      await removeReminders(request, name);
    }
  });
});
