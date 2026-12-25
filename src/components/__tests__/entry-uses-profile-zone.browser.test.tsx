/**
 * A time is typed and shown on the profile's wall clock, whatever the
 * device's clock says (#2279). The browser here runs in UTC, the profile is
 * in New York.
 *
 * Mutation check: give `instantFromField` the browser's zone in any of the
 * forms below and its case turns red.
 */
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { pinDate } from "../../../tests/browser/clock";
import { stubFetch } from "../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../tests/browser/render";
import { MeasurementForm } from "@/components/measurements/measurement-form";
import { IntakeEditDialog } from "@/components/medications/intake-edit-dialog";
import { LogIntakeDialog } from "@/components/medications/log-intake-dialog";

const NOW = "2026-12-24T17:05:00.000Z";
const NEW_YORK = { user: { timezone: "America/New_York" } };
const ZONE = '[data-slot="date-time-field-zone"]';

const texts = () =>
  [
    ...document.querySelectorAll<HTMLInputElement>(
      '[data-slot="date-time-field"] input[type="text"]',
    ),
  ].map((input) => input.value);

it("opens a new entry at the profile's now, names the zone and saves that instant", async () => {
  pinDate(NOW);
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("POST", "/api/measurements", { data: { id: "m1" } });
  const { screen } = await renderWithApp(
    <MeasurementForm defaultType="WEIGHT" />,
    NEW_YORK,
  );
  expect(texts()).toEqual(["12/24/2026", "12:05 PM"]);
  expect(document.querySelector(ZONE)?.textContent).toBe("New York, 12:05 PM");

  await screen.getByLabelText("Value (kg)").fill("80");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("POST", "/api/measurements").length)
    .toBe(1);
  expect(api.calls("POST", "/api/measurements")[0].body).toMatchObject({
    measuredAt: NOW,
  });
});

it("says nothing about the zone while both clocks agree", async () => {
  pinDate(NOW);
  stubFetch().on("GET", /.*/, { data: [] });
  await renderWithApp(<MeasurementForm defaultType="WEIGHT" />, {
    user: { timezone: "Africa/Abidjan" },
  });
  expect(document.querySelectorAll(ZONE)).toHaveLength(0);
});

it("counts a dose typed at its scheduled time for that dose", async () => {
  pinDate("2026-12-25T18:00:00.000Z");
  const slot = "2026-12-25T13:00:00.000Z";
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("GET", "/api/medications/med/dose-history", {
      data: {
        rows: [{ kind: "slot", at: slot, timeOfDay: "08:00", state: "missed" }],
      },
    })
    .on("POST", "/api/medications/med/intake", { data: { id: "i1" } });
  const { screen } = await renderWithApp(
    <LogIntakeDialog
      open
      onOpenChange={() => {}}
      medications={[
        {
          id: "med",
          name: "Ramipril",
          dose: "5 mg",
          active: true,
          intakeActionable: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          schedules: [
            {
              windowStart: "08:00",
              windowEnd: "08:00",
              timesOfDay: ["08:00"],
              daysOfWeek: null,
              label: null,
              dose: null,
            },
          ],
        } as never,
      ]}
    />,
    NEW_YORK,
  );
  const time = document.querySelector<HTMLInputElement>(
    '[data-slot="time-field"] input[type="text"]',
  )!;
  await userEvent.fill(time, "08:00");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() =>
      document
        .querySelector('[data-slot="intake-form-counts-for"]')
        ?.getAttribute("data-kind"),
    )
    .toBe("slot");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("POST", "/api/medications/med/intake").length)
    .toBe(1);
  expect(
    api.calls("POST", "/api/medications/med/intake")[0].body,
  ).toMatchObject({ takenAt: slot, scheduledFor: slot });
});

it("opens a recorded dose at the time the history shows", async () => {
  stubFetch().on("GET", /.*/, { data: [] });
  await renderWithApp(
    <IntakeEditDialog
      medicationId="med"
      event={{ id: "i", takenAt: "2026-12-24T13:00:00.000Z", skipped: false }}
      onClose={() => {}}
    />,
    NEW_YORK,
  );
  expect(texts()).toEqual(["12/24/2026", "08:00 AM"]);
});
