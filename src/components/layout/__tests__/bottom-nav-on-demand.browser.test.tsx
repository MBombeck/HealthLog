/**
 * The tab bar's two sheets load on demand, not with every page. This taps the
 * real bar on a phone: each sheet opens on the first tap, closes, opens again,
 * and gives the focus back to the button that opened it.
 */
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";

import { BottomNav } from "../bottom-nav";

const isOpen = (testId: string) =>
  document
    .querySelector(`[data-testid="${testId}"]`)
    ?.closest('[role="dialog"]')
    ?.getAttribute("data-state") === "open";

describe("the tab bar's sheets", () => {
  it.each([
    ["bottom-nav-capture", "capture-picker-options"],
    ["bottom-nav-more", "bottom-nav-more-sheet"],
  ])("%s opens, closes and opens again", async (button, content) => {
    await page.viewport(390, 844);
    await renderWithApp(<BottomNav />);
    const trigger = page.getByTestId(button);
    await expect.element(trigger).toBeVisible();
    expect(isOpen(content)).toBe(false);

    for (let round = 0; round < 2; round += 1) {
      await userEvent.click(trigger);
      await expect.poll(() => isOpen(content)).toBe(true);
      await userEvent.keyboard("{Escape}");
      await expect
        .poll(() => document.querySelector(`[data-testid="${content}"]`))
        .toBeNull();
      await expect
        .poll(() => document.activeElement?.getAttribute("data-testid"))
        .toBe(button);
    }
  });
});
