/**
 * A clamped note can be read in full from the card itself.
 *
 * The list clamps a visit's reason and outcome to three lines. The edit sheet
 * shows the rest only to someone who may manage the visit; a delegate who may
 * only read it has no sheet. So the card carries its own way to the whole
 * note: one disclosure button, outside the card's open button (no button in a
 * button), shown only when a note is actually cut, with `aria-expanded`.
 *
 * Runs in a real browser because "cut" is a layout fact: a server render or a
 * DOM shim has no line boxes to overflow.
 */
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import type { Encounter } from "@/hooks/use-encounters";
import { VisitCard } from "../visit-card";

const LONG_REASON = "Questions:\n- one\n- two\n- three\n- four\n- five";
const LONG_OUTCOME =
  "Dose stays.\nLabs in three months.\nMornings.\nCall back.";

function visit(over: Partial<Encounter> = {}): Encounter {
  return {
    id: "v1",
    occurredAt: "2026-08-01T09:00:00.000Z",
    status: "DONE",
    kind: "ROUTINE",
    practitioner: null,
    reason: LONG_REASON,
    outcome: LONG_OUTCOME,
    bodySite: null,
    laterality: null,
    reminderNextDueAt: null,
    createdAt: "2026-08-01T09:00:00.000Z",
    updatedAt: "2026-08-01T09:00:00.000Z",
    ...over,
  } as Encounter;
}

const toggle = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-slot="visit-card-notes-toggle"]',
  );
const reason = () =>
  document.querySelector<HTMLElement>('[data-slot="visit-card-reason"]')!;
const outcome = () =>
  document.querySelector<HTMLElement>('[data-slot="visit-card-outcome"] dd')!;
const cut = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;

describe("<VisitCard> clamped notes", () => {
  for (const [who, onOpen] of [
    ["a delegate who may only read the visit", undefined],
    ["someone who may manage it", () => {}],
  ] as const) {
    it(`lets ${who} read a cut note in full in place`, async () => {
      await renderWithApp(
        <div style={{ width: 360 }}>
          <VisitCard encounter={visit()} onOpen={onOpen} />
        </div>,
      );
      await expect.poll(() => toggle()).not.toBeNull();
      const button = toggle()!;
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.getAttribute("aria-label")).toBeTruthy();
      // The toggle's row is no taller than its icon: no empty strip under it.
      expect(
        button.parentElement!.getBoundingClientRect().height,
      ).toBeLessThanOrEqual(16);
      // Never a button inside the card's open button.
      expect(button.closest('[data-slot="visit-card-open"]')).toBeNull();
      expect(button.getAttribute("aria-controls")).toContain(reason().id);
      expect(button.getAttribute("aria-controls")).toContain(outcome().id);
      expect(cut(reason())).toBe(true);

      await page.elementLocator(button).click();
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(cut(reason())).toBe(false);
      expect(cut(outcome())).toBe(false);
      expect(reason().textContent).toBe(LONG_REASON);

      await page.elementLocator(button).click();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(cut(reason())).toBe(true);
    });
  }

  it("offers nothing when no note is cut", async () => {
    await renderWithApp(
      <div style={{ width: 360 }}>
        <VisitCard encounter={visit({ reason: "Short.", outcome: "Fine." })} />
      </div>,
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(toggle()).toBeNull();
  });
});
