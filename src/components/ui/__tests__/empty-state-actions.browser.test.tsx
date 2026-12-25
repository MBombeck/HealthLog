/**
 * An empty state's actions stay inside its card on a phone: two of them wrap
 * or stack, and a label wider than the card wraps in its button (the empty
 * lab page in German ran off the screen).
 */
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

import { renderWithApp } from "../../../../tests/browser/render";

const long = <Button>Aus Apple Health oder CSV importieren</Button>;
const add = <Button>Ersten Wert erfassen</Button>;

const ACTIONS: [string, ReactNode][] = [
  ["one long action", long],
  [
    "two loose actions",
    <>
      {long}
      {add}
    </>,
  ],
  [
    "a pair",
    <ActionPair key="pair">
      {long}
      {add}
    </ActionPair>,
  ],
];

it.each(
  ACTIONS.flatMap(([name, action]) =>
    [320, 390].map((w) => ({ name, action, w })),
  ),
)("keeps $name inside the card at $w px", async ({ action, w }) => {
  await page.viewport(w, 800);
  // The page's own padding.
  const { screen } = await renderWithApp(
    <div className="p-4">
      <EmptyState
        icon={<svg />}
        title="Noch keine Laborwerte"
        action={action}
      />
    </div>,
  );
  const card = screen.container
    .querySelector('[data-slot="empty-state"]')!
    .getBoundingClientRect();
  for (const button of screen.container.querySelectorAll("button")) {
    const box = button.getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(card.right);
    expect(box.left).toBeGreaterThanOrEqual(card.left);
    // The label is inside its button too.
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight + 1);
  }
});
