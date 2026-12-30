/**
 * `<NumberInput>` typed into key by key, which is what a phone keypad does and
 * `fill()` does not: bound to the parsed number, the scan review turned
 * "1.08" into 108 and the wizard refused to let "7" become "14".
 */
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import type { Locale } from "@/lib/i18n/config";

import { renderWithApp } from "../../../../tests/browser/render";
import { NumberInput } from "../number-input";

async function mount(
  initial: number | null,
  props: Partial<Parameters<typeof NumberInput>[0]> = {},
  locale: Locale = "en",
) {
  const seen = vi.fn();
  function Harness() {
    const [value, setValue] = useState<number | null>(initial);
    return (
      <NumberInput
        aria-label="field"
        value={value}
        onValue={(next) => {
          seen(next);
          if (next !== null) setValue(next);
        }}
        {...props}
      />
    );
  }
  const { screen } = await renderWithApp(<Harness />, { locale });
  const field = screen.getByLabelText("field");
  return { field, seen };
}

describe("<NumberInput>", () => {
  it.each(["1.08", "1,08"])("takes %s one key at a time", async (typed) => {
    const { field, seen } = await mount(null);
    await field.click();
    await userEvent.keyboard(typed);
    await expect.element(field).toHaveValue(typed);
    expect(seen).toHaveBeenLastCalledWith(1.08);
  });

  it("lets a number be deleted and another typed over it", async () => {
    const { field, seen } = await mount(7, { whole: true, min: 1, max: 365 });
    await field.click();
    await userEvent.keyboard("{End}{Backspace}14");
    await expect.element(field).toHaveValue("14");
    expect(seen).toHaveBeenLastCalledWith(14);
  });

  it("marks a number out of range and puts the committed one back on leaving", async () => {
    const { field, seen } = await mount(7, { whole: true, min: 1, max: 31 });
    await field.click();
    await userEvent.keyboard("{End}1");
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(seen).not.toHaveBeenCalled();
    await userEvent.tab();
    await expect.element(field).toHaveValue("7");
  });

  it("keeps unreadable text on screen when the form holds it as NaN", async () => {
    const onUnreadable = vi.fn();
    const { field } = await mount(NaN, { onUnreadable });
    await field.click();
    await userEvent.keyboard("abc");
    await userEvent.tab();
    await expect.element(field).toHaveValue("abc");
    expect(onUnreadable).toHaveBeenCalled();
  });

  it("opens in the reader's notation", async () => {
    const { field } = await mount(1.5, {}, "de");
    await expect.element(field).toHaveValue("1,5");
  });
});
