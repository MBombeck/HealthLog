/** The search opens a card's sheet also while its page is already open. */
import { useState } from "react";
import { expect, it } from "vitest";

import { useOpenOnAnchor } from "@/components/settings/use-open-on-anchor";
import { announceAnchor } from "@/lib/dom/scroll-to-anchor";

import { renderWithApp } from "../../../../tests/browser/render";

function Card() {
  const [opened, setOpened] = useState(0);
  useOpenOnAnchor("share-invite", () => setOpened((times) => times + 1));
  return <p>opened {opened}</p>;
}

it("opens each time its anchor is followed, and for no other", async () => {
  const { screen } = await renderWithApp(<Card />);
  await expect.element(screen.getByText("opened 0")).toBeInTheDocument();
  announceAnchor("record-activity");
  announceAnchor("share-invite");
  await expect.element(screen.getByText("opened 1")).toBeInTheDocument();
  announceAnchor("share-invite");
  await expect.element(screen.getByText("opened 2")).toBeInTheDocument();
});
