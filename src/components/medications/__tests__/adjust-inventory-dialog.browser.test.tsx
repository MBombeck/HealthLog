/** What "Correct container" sends: only what the person changed. */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { AdjustInventoryDialog } from "@/components/medications/sections/inventory-dialogs";
import type { InventoryItem } from "@/components/medications/sections/inventory-shared";

const PATH = "/api/medications/m1/inventory/p1";

const UNKNOWN: InventoryItem = {
  id: "p1",
  state: "ACTIVE",
  containerType: "OTHER",
  unitsTotal: null,
  unitsRemaining: null,
  printedExpiry: null,
  firstUseAt: null,
  manufacturer: null,
};

async function open(item: InventoryItem) {
  const api = stubFetch().on("PATCH", PATH, { data: { id: "p1" } });
  const { screen } = await renderWithApp(
    <AdjustInventoryDialog medicationId="m1" item={item} onClose={() => {}} />,
  );
  return {
    remaining: screen.getByRole("spinbutton"),
    maker: screen.getByRole("textbox", { name: "Manufacturer" }),
    save: screen.getByRole("button", { name: "Save" }),
    sent: () => api.calls("PATCH", PATH).map((call) => call.body),
  };
}

it("saves the maker of a pack whose contents nobody knows", async () => {
  const { maker, save, sent } = await open(UNKNOWN);
  await maker.fill("Testpharma");
  await save.click();
  await expect.poll(sent).toEqual([{ manufacturer: "Testpharma" }]);
});

it("saves the contents once they are typed", async () => {
  const { remaining, save, sent } = await open(UNKNOWN);
  await remaining.fill("30");
  await save.click();
  await expect.poll(sent).toEqual([{ unitsRemaining: 30 }]);
});

it("does not save a known count that was emptied", async () => {
  const { remaining, save } = await open({
    ...UNKNOWN,
    unitsTotal: 30,
    unitsRemaining: 12,
  });
  await remaining.fill("");
  await expect.element(save).toBeDisabled();
});
