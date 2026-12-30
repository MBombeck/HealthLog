/**
 * A date or a time that cannot be read stays in the field and holds the save.
 * The field used to put its old value back, so "31.11." was saved as today.
 */
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { Button } from "../button";
import { DateTimeField } from "../date-time-field";
import { ResponsiveSheet } from "../responsive-sheet";

const TODAY = "2026-11-20T09:30";

/** The two ways a form saves: a submit, and a click in a sheet's footer. */
function Harness({
  as,
  onSave,
}: {
  as: "form" | "sheet";
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(TODAY);
  const field = (
    <DateTimeField
      value={value}
      onChange={setValue}
      max={TODAY}
      timeZone="UTC"
      data-testid="when"
    />
  );
  if (as === "form") {
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(value);
        }}
      >
        {field}
        <Button type="submit">Save</Button>
      </form>
    );
  }
  return (
    <ResponsiveSheet
      open
      onOpenChange={() => {}}
      title="Sheet"
      footer={<Button onClick={() => onSave(value)}>Save</Button>}
    >
      {field}
    </ResponsiveSheet>
  );
}

async function mount(as: "form" | "sheet") {
  const onSave = vi.fn();
  const { screen } = await renderWithApp(<Harness as={as} onSave={onSave} />, {
    locale: "de",
  });
  const inputs = screen.getByRole("textbox");
  return {
    onSave,
    date: inputs.nth(0),
    time: inputs.nth(1),
    save: screen.getByRole("button", { name: "Save" }),
  };
}

describe.each(["form", "sheet"] as const)("in a %s", (as) => {
  it.each([
    ["31.11.2026", "no such day"],
    ["31.11.", "no year"],
    ["21.11.2026", "after the last day the field takes"],
  ])("keeps %s (%s) and saves nothing", async (typed) => {
    const { date, save, onSave } = await mount(as);
    await userEvent.fill(date, typed);
    await userEvent.click(save);
    await expect.element(date).toHaveValue(typed);
    await expect.element(date).toHaveAttribute("aria-invalid", "true");
    await expect.element(date).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.fill(date, "19.11.2026");
    await userEvent.click(save);
    expect(onSave).toHaveBeenCalledExactlyOnceWith("2026-11-19T09:30");
  });

  it("keeps a time it cannot read and saves nothing", async () => {
    const { time, save, onSave } = await mount(as);
    await userEvent.fill(time, "25:99");
    await userEvent.click(save);
    await expect.element(time).toHaveValue("25:99");
    expect(onSave).not.toHaveBeenCalled();

    await userEvent.fill(time, "08:15");
    await userEvent.click(save);
    expect(onSave).toHaveBeenCalledExactlyOnceWith("2026-11-20T08:15");
  });
});
