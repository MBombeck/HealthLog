/** The chosen option carries its state, not only a tick nobody hears. */
import { expect, it } from "vitest";

import { renderWithApp } from "../../../../tests/browser/render";
import { SearchSelect } from "../search-select";

it("tells a screen reader which option is chosen", async () => {
  const { screen } = await renderWithApp(
    <SearchSelect
      slot="marker"
      label="Marker"
      value="b"
      selected="Beta"
      term=""
      onTermChange={() => {}}
      searchLabel="Search"
      emptyLabel="Nothing found"
      groups={[
        {
          options: [
            { id: "a", label: "Alpha" },
            { id: "b", label: "Beta" },
          ],
          onSelect: () => {},
        },
      ]}
    />,
  );
  await screen.getByRole("combobox", { name: "Marker" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Beta", pressed: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Alpha", pressed: false }))
    .toBeVisible();
});
