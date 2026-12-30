/**
 * The arrow that takes a row to an end is disabled there. The keyboard stays
 * on the row, on the arrow that still moves it.
 */
import { useState } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { ArrangeList } from "@/components/ui/arrange-list";

import { renderWithApp } from "../../../../tests/browser/render";

function List() {
  const [ids, setIds] = useState(["Alpha", "Beta", "Gamma"]);
  return (
    <ArrangeList
      items={ids.map((id) => ({ id, label: id }))}
      onReorder={(from, to) => {
        const next = ids.filter((id) => id !== from);
        next.splice(ids.indexOf(to), 0, from);
        setIds(next);
      }}
    />
  );
}

it("moves focus to the other arrow when a row reaches an end", async () => {
  const { screen } = await renderWithApp(<List />);
  const arrows = () => [
    ...screen.container.querySelectorAll<HTMLElement>(
      '[data-slot^="arrange-up"], [data-slot^="arrange-down"]',
    ),
  ];
  const at = () => arrows().indexOf(document.activeElement as HTMLElement);

  arrows()[2].focus(); // Beta, up
  await userEvent.keyboard("{Enter}");
  await expect.poll(at).toBe(1); // first row, down
  await userEvent.keyboard("{Enter}");
  await expect.poll(at).toBe(3); // second row, still down
  await userEvent.keyboard("{Enter}");
  await expect.poll(at).toBe(4); // last row, up
});
