/**
 * Two actions in an empty state wrap on a phone instead of running out of the
 * card and off the screen (the empty lab page in German).
 */
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

import { renderWithApp } from "../../../../tests/browser/render";

it.each([320, 390])(
  "keeps both actions inside the card at %i px",
  async (w) => {
    await page.viewport(w, 800);
    const { screen } = await renderWithApp(
      <EmptyState
        icon={<svg />}
        title="Noch keine Laborwerte"
        action={
          <>
            <Button>Laborbericht importieren</Button>
            <Button>Laborwert hinzufügen</Button>
          </>
        }
      />,
    );
    const card = screen.container
      .querySelector('[data-slot="empty-state"]')!
      .getBoundingClientRect();
    for (const button of screen.container.querySelectorAll("button")) {
      const box = button.getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(card.right);
      expect(box.left).toBeGreaterThanOrEqual(card.left);
    }
  },
);
