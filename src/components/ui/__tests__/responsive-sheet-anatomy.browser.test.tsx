/**
 * The anatomy every sheet shares: header and footer stay put, only the body
 * scrolls. Whatever the body holds (a note grown to sixty lines, a form that
 * loads after the sheet opens), Save in the footer stays inside the viewport,
 * on the phone's bottom sheet and on the desktop dialog alike. A real browser,
 * because the class of bug is layout.
 */
import { useEffect, useState } from "react";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { Button } from "../button";
import { ResponsiveSheet } from "../responsive-sheet";
import { Textarea } from "../textarea";
import { renderWithApp } from "../../../../tests/browser/render";

const LONG_NOTE = Array.from(
  { length: 60 },
  (_, i) => `- Question ${i + 1}: lorem ipsum dolor sit amet`,
).join("\n");

/** The form arrives after the sheet opened, as a form loaded on demand does. */
function Sheet() {
  const [note, setNote] = useState(LONG_NOTE);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return (
    <ResponsiveSheet
      open
      onOpenChange={() => undefined}
      title="Edit"
      footer={<Button>Save</Button>}
    >
      {loaded ? (
        <form className="space-y-4">
          <Textarea
            id="note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </form>
      ) : (
        <div className="h-10" />
      )}
    </ResponsiveSheet>
  );
}

/**
 * Every finite animation (the sheet's slide, the dialog's zoom) has ended or
 * was cancelled; a looping one (a spinner) never ends and is not waited for.
 */
async function settled() {
  await Promise.all(
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.effect?.getComputedTiming().endTime !== Infinity,
      )
      .map((animation) => animation.finished.catch(() => undefined)),
  );
}

function slot(name: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
  if (!el) throw new Error(`no ${name}`);
  return el;
}

describe("<ResponsiveSheet> anatomy", () => {
  for (const [variant, width, height] of [
    ["sheet", 390, 664],
    ["dialog", 1280, 400],
  ] as const) {
    it(`keeps the footer in the viewport and scrolls only the body (${variant})`, async () => {
      await page.viewport(width, height);
      await renderWithApp(<Sheet />);
      await expect
        .poll(() => slot("responsive-sheet-content").dataset.variant)
        .toBe(variant);
      await expect
        .poll(() => {
          const body = slot("responsive-sheet-body");
          return body.scrollHeight > body.clientHeight + 1;
        })
        .toBe(true);
      // Measure the sheet at rest: while it slides or fades in, its footer
      // is still on the way to its place.
      await settled();
      const footer = slot("responsive-sheet-footer").getBoundingClientRect();
      const body = slot("responsive-sheet-body").getBoundingClientRect();
      expect(footer.height).toBeGreaterThan(0);
      expect(footer.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
      expect(body.bottom).toBeLessThanOrEqual(footer.top + 1);
      // The body is the scroll port: it really scrolls, and its end comes
      // into view above the footer.
      const port = slot("responsive-sheet-body");
      port.scrollTop = port.scrollHeight;
      expect(port.scrollTop).toBeGreaterThan(0);
      const note = document.getElementById("note") as HTMLTextAreaElement;
      expect(note.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        footer.top + 1,
      );
      // The note shows in full; the body scrolls, not the field.
      expect(note.scrollHeight).toBeLessThanOrEqual(note.clientHeight + 1);
    });
  }
});
