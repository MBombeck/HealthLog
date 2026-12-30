/**
 * The reminder timing sends the number that was typed, also one outside the
 * limits, so the server can refuse it. With the limits on the field, "1000"
 * was stored as the 100 it passed through and reported as saved.
 */
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { RemindersSection } from "../reminders-section";

it("sends a number outside the limits as it was typed", async () => {
  const settings = { reminderLateMinutes: 120, reminderMissedMinutes: 240 };
  const api = stubFetch()
    .on("GET", "/api/admin/settings", { data: settings })
    .on("PUT", "/api/admin/settings", { data: settings });
  const { screen } = await renderWithApp(<RemindersSection />, {
    locale: "en",
  });
  const late = screen.getByRole("textbox").first();
  await expect.element(late).toHaveValue("120");
  await userEvent.clear(late);
  await late.click();
  await userEvent.keyboard("1000");
  await screen.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => api.calls("PUT", "/api/admin/settings").map((c) => c.body))
    .toEqual([{ reminderLateMinutes: 1000 }]);
});
