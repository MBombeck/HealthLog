/**
 * "Skip" on a card whose next dose lies too far ahead to be recorded at once
 * opens the intake form. The form skips the dose the card showed, on whatever
 * day, and not nothing.
 */
import { expect, it } from "vitest";

import { useCardIntake } from "@/components/medications/use-card-intake";
import { pinDate } from "../../../../tests/browser/clock";
import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

const MEDICATION = { id: "med", name: "M", dose: "5 mg", schedules: [] };

function Card({ slot }: { slot: string }) {
  const { recordIntake, dialog } = useCardIntake(MEDICATION);
  return (
    <>
      <button
        onClick={() =>
          recordIntake(true, { at: new Date(slot), binding: "extra" })
        }
      >
        Skip it
      </button>
      {dialog}
    </>
  );
}

it.each([
  ["more than six hours ahead", "2026-12-25T21:15:00.000Z", "22:15"],
  ["on the next day", "2026-12-26T19:00:00.000Z", "20:00"],
])("skips a dose %s", async (_when, slot, timeOfDay) => {
  // 10:20 in Berlin.
  pinDate("2026-12-25T09:20:00.000Z");
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("GET", "/api/medications/med/dose-history", {
      data: {
        rows: [{ kind: "slot", at: slot, timeOfDay, state: "upcoming" }],
      },
    })
    .on("POST", "/api/medications/med/intake", { data: { id: "i" } });
  const { screen } = await renderWithApp(<Card slot={slot} />, {
    user: { timezone: "Europe/Berlin" },
  });

  await screen.getByRole("button", { name: "Skip it" }).click();
  await expect
    .poll(() =>
      document
        .querySelector('[data-slot="intake-form-counts-for"]')
        ?.getAttribute("data-kind"),
    )
    .toBe("skip");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("POST", "/api/medications/med/intake").length)
    .toBe(1);
  expect(
    api.calls("POST", "/api/medications/med/intake")[0].body,
  ).toMatchObject({ skipped: true, scheduledFor: slot });
});
