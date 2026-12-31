import { expect, it, vi } from "vitest";

import { renderWithApp } from "../../../../../tests/browser/render";
import { CoachInput } from "../coach-input";

/**
 * Korean, Chinese and Japanese are written through an input method, where
 * Enter accepts the word being composed. The Coach sent the half-written
 * question on that press.
 */
it("sends on Enter, and not on the Enter that accepts a composed word", async () => {
  const onSubmit = vi.fn();
  const { screen } = await renderWithApp(
    <CoachInput value="혈압이" onChange={() => {}} onSubmit={onSubmit} />,
  );
  const field = screen.getByRole("textbox").element();
  const pressEnter = (marks: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...marks,
    });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };

  // Chrome and Firefox: the press is part of the composition.
  expect(pressEnter({ isComposing: true, keyCode: 229 })).toBe(false);
  // Safari: the composition has already ended, the key code tells.
  expect(pressEnter({ isComposing: false, keyCode: 229 })).toBe(false);
  expect(onSubmit).not.toHaveBeenCalled();

  pressEnter({ keyCode: 13 });
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
