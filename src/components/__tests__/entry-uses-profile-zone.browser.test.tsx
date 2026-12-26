/**
 * A time is typed and shown on the profile's wall clock, whatever the
 * device's clock says (#2279). The browser here runs in UTC, the profile is
 * in New York.
 *
 * Mutation check: give `instantFromField` the browser's zone in any of the
 * forms below and its case turns red.
 */
import { act, useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { pinDate } from "../../../tests/browser/clock";
import { stubFetch } from "../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../tests/browser/render";
import { MeasurementForm } from "@/components/measurements/measurement-form";
import { IntakeEditDialog } from "@/components/medications/intake-edit-dialog";
import {
  IntakeFormFields,
  intakeWriteOf,
  useIntakeFormState,
} from "@/components/medications/intake-form/intake-form";
import { LogIntakeDialog } from "@/components/medications/log-intake-dialog";
import { storeTimezone } from "@/lib/timezone-mirror";

afterEach(() => vi.restoreAllMocks());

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
        },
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

it("skips the dose it was opened from until the time is changed", async () => {
  // 10:20 in New York, with 21:15 to come.
  pinDate("2026-12-25T15:20:00.000Z");
  const evening = "2026-12-26T02:15:00.000Z";
  stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("GET", "/api/medications/med/dose-history", {
      data: {
        rows: [
          { kind: "slot", at: evening, timeOfDay: "21:15", state: "upcoming" },
        ],
      },
    });
  const medication = { id: "med", name: "M", dose: "5 mg", schedules: [] };
  let write: unknown;
  function Opened() {
    const form = useIntakeFormState({ medication, initialSlotAt: evening });
    useEffect(() => {
      write = intakeWriteOf(form);
    });
    return (
      <IntakeFormFields form={form} medication={medication} idPrefix="t" />
    );
  }
  const { screen } = await renderWithApp(<Opened />, NEW_YORK);
  const line = () =>
    document.querySelector('[data-slot="intake-form-counts-for"]');

  await screen.getByRole("button", { name: "Skipped", exact: true }).click();
  await expect.poll(() => line()?.getAttribute("data-kind")).toBe("skip");
  expect(line()?.textContent).toContain("09:15 PM");
  expect(write).toMatchObject({ skipped: true, scheduledFor: evening });

  await userEvent.fill(
    document.querySelector<HTMLInputElement>(
      '[data-slot="time-field"] input[type="text"]',
    )!,
    "09:20",
  );
  await userEvent.keyboard("{Enter}");
  // The free rule: nothing in reach, so nothing to skip. It never turns into
  // a take by itself; the person can switch it.
  await expect.poll(() => line()?.getAttribute("data-kind")).toBe("none");
  expect(write).toMatchObject({ skipped: true });
  expect(write).not.toHaveProperty("scheduledFor");
  await screen.getByRole("button", { name: "Taken", exact: true }).click();
  await expect.poll(() => line()?.getAttribute("data-kind")).toBe("extra");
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

it("keeps an untouched edit to the millisecond when the profile's zone changes under it", async () => {
  pinDate(NOW);
  const stored = "2026-12-24T13:00:37.123Z";
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("PUT", "/api/medications/med/intake/i", { data: {} });
  const { screen } = await renderWithApp(
    <IntakeEditDialog
      medicationId="med"
      event={{ id: "i", takenAt: stored, skipped: false }}
      onClose={() => {}}
    />,
    { user: { timezone: "Europe/Berlin" } },
  );
  act(() => storeTimezone("America/New_York"));
  // The text stands, and so does the zone it is written in.
  expect(texts()).toEqual(["12/24/2026", "02:00 PM"]);
  expect(document.querySelector(ZONE)?.textContent).toBe("Berlin, 06:05 PM");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("PUT", "/api/medications/med/intake/i").length)
    .toBe(1);
  expect(
    api.calls("PUT", "/api/medications/med/intake/i")[0].body,
  ).toMatchObject({ takenAt: stored });
});

it("saves a new entry at the time it shows when the zone changes under it", async () => {
  pinDate(NOW);
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("POST", "/api/measurements", { data: { id: "m1" } });
  const { screen } = await renderWithApp(
    <MeasurementForm defaultType="WEIGHT" />,
    { user: { timezone: "Europe/Berlin" } },
  );
  await screen.getByLabelText("Value (kg)").fill("80");
  act(() => storeTimezone("America/New_York"));
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("POST", "/api/measurements").length)
    .toBe(1);
  expect(api.calls("POST", "/api/measurements")[0].body).toMatchObject({
    measuredAt: NOW,
  });
});

it("renders without a note on a device that does not know its zone", async () => {
  pinDate(NOW);
  stubFetch().on("GET", /.*/, { data: [] });
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      const options = real.call(this);
      return options.timeZone === "UTC"
        ? { ...options, timeZone: "Etc/Unknown" }
        : options;
    },
  );
  await renderWithApp(<MeasurementForm defaultType="WEIGHT" />, {
    user: { timezone: "Europe/Berlin" },
  });
  expect(texts()).toEqual(["12/24/2026", "06:05 PM"]);
  expect(document.querySelectorAll(ZONE)).toHaveLength(0);
});
