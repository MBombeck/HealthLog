/**
 * The dose field of the form that corrects a recorded dose: it opens on what
 * was recorded, sends only an amount the person changed, and is gone for a
 * skipped dose.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { IntakeEditDialog } from "@/components/medications/intake-edit-dialog";

const TAKEN_AT = "2026-10-01T08:00:37.123Z";
const PATH = "/api/medications/m/intake/i";

async function open(doseTaken: string | null) {
  const api = stubFetch()
    .on("GET", /.*/, { data: [] })
    .on("PUT", PATH, { data: {} });
  const { screen } = await renderWithApp(
    <IntakeEditDialog
      medicationId="m"
      event={{ id: "i", takenAt: TAKEN_AT, skipped: false, doseTaken }}
      onClose={() => {}}
    />,
  );
  const dialog = screen.getByRole("dialog");
  return {
    dialog,
    dose: dialog.getByRole("textbox", { name: "Dose", exact: true }),
    async saved() {
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(() => api.calls("PUT", PATH).length).toBe(1);
      return api.calls("PUT", PATH)[0].body;
    },
  };
}

it("opens on the recorded amount and leaves an untouched one out", async () => {
  const form = await open("half a pen");
  await expect.element(form.dose).toHaveValue("half a pen");
  expect(await form.saved()).toEqual({ skipped: false, takenAt: TAKEN_AT });
});

it("sends a changed amount", async () => {
  const changed = await open(null);
  await changed.dose.fill(" 2 mg ");
  expect(await changed.saved()).toMatchObject({ doseTaken: "2 mg" });
});

it("sends null for an emptied field", async () => {
  const emptied = await open("half a pen");
  await emptied.dose.fill("");
  expect(await emptied.saved()).toMatchObject({ doseTaken: null });
});

it("has no amount for a skipped dose", async () => {
  const form = await open("half a pen");
  await form.dose.fill("2 mg");
  await form.dialog.getByRole("switch").click();
  await expect.element(form.dose).not.toBeInTheDocument();
  expect(await form.saved()).toEqual({ skipped: true, takenAt: TAKEN_AT });
});
