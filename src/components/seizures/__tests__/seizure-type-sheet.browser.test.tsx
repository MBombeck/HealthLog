/**
 * The rescue dose of a seizure type: a dose that is not a number is refused at
 * the sheet. It used to be read as "no dose" and cleared the stored one.
 */
import { expect, it, vi } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { SeizureTypeSheet } from "../seizure-type-sheet";

type SheetType = NonNullable<Parameters<typeof SeizureTypeSheet>[0]["type"]>;

const TYPE = {
  id: "st-1",
  label: "Focal",
  ilaeType: "FOCAL_PRESERVED",
  usualDurationSec: null,
  rescuePlan: null,
  rescueMedicationId: "med-1",
  rescueMedicationName: "Midazolam",
  rescueDoseAmount: 2.5,
  rescueDoseUnit: "mg",
  rescueRoute: null,
} as unknown as SheetType;

it("refuses a dose typed with its unit and keeps the stored one", async () => {
  const api = stubFetch()
    .on("GET", "/api/medications", { data: [] })
    .on("PATCH", "/api/seizures/types/st-1", { data: TYPE });
  const onClose = vi.fn();
  const { screen } = await renderWithApp(
    <SeizureTypeSheet open type={TYPE} onClose={onClose} />,
    { locale: "de" },
  );
  const dose = screen.getByLabelText("Dosis");
  await expect.element(dose).toHaveValue("2,5");
  await dose.fill("5 mg");
  await screen.getByRole("button", { name: "Speichern" }).click();
  await expect
    .element(screen.getByText("Gib einen gültigen Wert ein."))
    .toBeVisible();
  expect(api.calls("PATCH", "/api/seizures/types/st-1")).toEqual([]);

  await dose.fill("5,5");
  await screen.getByRole("button", { name: "Speichern" }).click();
  await expect.poll(() => onClose.mock.calls.length).toBe(1);
  expect(api.calls("PATCH", "/api/seizures/types/st-1")[0].body).toMatchObject({
    rescueDoseAmount: 5.5,
  });
});
