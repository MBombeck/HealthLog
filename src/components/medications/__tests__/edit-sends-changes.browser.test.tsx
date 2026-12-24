/**
 * What the web's medication editors put on the wire. The bodies themselves
 * are asserted in `edit-keeps-every-field.test.ts`; these cases hold the
 * dialog and the settings row to using them.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { snapshotToWizardPayload } from "@/components/medications/detail/snapshot-wizard-payload";
import type { MedicationDetailSnapshot } from "@/components/medications/detail/medication-detail-tabs";
import { GraceRow } from "@/components/medications/sections/settings-section";
import { MedicationWizardDialog } from "@/components/medications/wizard/medication-wizard-dialog";

const PATH = "/api/medications/m1";

const SCHEDULE = {
  id: "s1",
  windowStart: "08:00",
  windowEnd: "12:00",
  label: "Morning",
  dose: null,
  unitsPerDose: 0.5,
  daysOfWeek: null,
  timesOfDay: ["08:00"],
  rrule: "FREQ=DAILY",
  scheduleType: "CYCLIC",
  cyclicOnWeeks: 3,
  cyclicOffWeeks: 1,
  reminderGraceMinutes: 45,
};

const MEDICATION: MedicationDetailSnapshot = {
  id: "m1",
  name: "Ramipril",
  dose: "1",
  category: "BLOOD_PRESSURE",
  treatmentClass: "GENERIC",
  deliveryForm: "ORAL",
  active: true,
  notificationsEnabled: true,
  pausedAt: null,
  startsOn: null,
  endsOn: "2026-12-31T00:00:00.000Z",
  schedules: [SCHEDULE],
};

const stub = () =>
  stubFetch()
    .on("GET", "/api/notifications/status", { data: { channels: [] } })
    .on("PUT", PATH, { data: { id: "m1" } });

async function openWizard(overrides: Partial<MedicationDetailSnapshot> = {}) {
  const api = stub();
  const { screen } = await renderWithApp(
    <MedicationWizardDialog
      open
      onOpenChange={() => {}}
      mode="edit"
      initial={snapshotToWizardPayload({ ...MEDICATION, ...overrides })}
    />,
  );
  return {
    screen,
    sent: () => api.calls("PUT", PATH).map((call) => call.body),
  };
}

it("a rename in the wizard sends the name and nothing else", async () => {
  const { screen, sent } = await openWizard();
  await screen.getByRole("textbox", { name: "Name" }).fill("Ramipril AL");
  await screen.getByRole("button", { name: /Review/ }).click();
  await screen.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(sent).toEqual([{ name: "Ramipril AL" }]);
});

it("renames a medication with no plan and a dose in words", async () => {
  const { screen, sent } = await openWizard({
    schedules: [],
    dose: "One tablet",
  });
  await screen.getByRole("textbox", { name: "Name" }).fill("Ramipril AL");
  await screen.getByRole("button", { name: /Dose/ }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Unit" }))
    .toHaveTextContent("One tablet");
  await screen.getByRole("button", { name: /Review/ }).click();
  await expect.element(screen.getByText("No schedule set up.")).toBeVisible();
  await screen.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(sent).toEqual([{ name: "Ramipril AL" }]);
});

it("offers no one-time dose beside another schedule", async () => {
  const { screen } = await openWizard({
    schedules: [SCHEDULE, { ...SCHEDULE, id: "s2" }],
  });
  await screen.getByRole("button", { name: "Edit" }).first().click();
  await expect.element(screen.getByRole("radiogroup")).toBeVisible();
  expect(screen.getByRole("radio").elements()).toHaveLength(6);
});

it("'No end date' in the wizard clears the stored end", async () => {
  const { screen, sent } = await openWizard();
  await screen.getByRole("button", { name: /Dose/ }).click();
  await screen.getByRole("button", { name: "Next" }).click();
  await screen.getByRole("switch", { name: "No end date" }).click();
  await screen.getByRole("button", { name: /Review/ }).click();
  await screen.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(sent).toEqual([{ endsOn: null }]);
});

it("the reminder length keeps every other field of each schedule", async () => {
  const api = stub();
  const { screen } = await renderWithApp(
    <GraceRow
      medicationId="m1"
      schedules={[SCHEDULE, { ...SCHEDULE, id: "s2", unitsPerDose: 2 }]}
      compact
    />,
  );
  await screen.getByRole("combobox").click();
  await screen.getByRole("option", { name: /^90/ }).click();
  await expect.poll(() => api.calls("PUT", PATH).length).toBe(1);
  const kept = {
    label: "Morning",
    scheduleType: "CYCLIC",
    cyclicOnWeeks: 3,
    cyclicOffWeeks: 1,
    windowEnd: "12:00",
    reminderGraceMinutes: 90,
  };
  expect(api.calls("PUT", PATH)[0].body).toMatchObject({
    schedules: [
      { ...kept, unitsPerDose: 0.5 },
      { ...kept, unitsPerDose: 2 },
    ],
  });
});
