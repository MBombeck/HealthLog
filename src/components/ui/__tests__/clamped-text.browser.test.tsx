/**
 * The one block for a person's clamped text, in a real browser.
 *
 * A cut text offers one chevron toggle in its last line, adding no row, with `aria-expanded` and `aria-controls`; opening shows the whole
 * text with its line breaks, and a short text offers nothing. "Cut" is a
 * layout fact, so this runs where there is layout.
 */
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { ClampedText } from "../clamped-text";

const LONG = "First line.\nSecond line.\nThird line.\nFourth line.";

const text = () => document.querySelector<HTMLElement>('[data-slot="note"]')!;
const toggle = () =>
  document.querySelector<HTMLButtonElement>('[data-slot="note-toggle"]');
const cut = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;

describe("<ClampedText>", () => {
  it("opens a cut text in place and closes it again", async () => {
    await renderWithApp(
      <div style={{ width: 320 }}>
        <ClampedText text={LONG} lines={2} slot="note" toggleSlot="note-toggle">
          {LONG}
        </ClampedText>
      </div>,
    );
    await expect.poll(() => toggle()).not.toBeNull();
    const button = toggle()!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(text().id);
    expect(button.getAttribute("aria-label")).toBeTruthy();
    // The chevron sits in the text's last line: the block is no taller
    // than the text.
    expect(
      Math.abs(
        text().parentElement!.getBoundingClientRect().height -
          text().getBoundingClientRect().height,
      ),
    ).toBeLessThan(1);
    expect(cut(text())).toBe(true);

    await page.elementLocator(button).click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(cut(text())).toBe(false);
    expect(text().textContent).toBe(LONG);

    await page.elementLocator(button).click();
    expect(cut(text())).toBe(true);
  });

  it("offers nothing for a text that fits", async () => {
    await renderWithApp(
      <div style={{ width: 320 }}>
        <ClampedText
          text="Short."
          lines={2}
          slot="note"
          toggleSlot="note-toggle"
        >
          Short.
        </ClampedText>
      </div>,
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(toggle()).toBeNull();
  });
});
