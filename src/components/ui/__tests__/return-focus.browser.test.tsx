/**
 * A question that is answered with Cancel or Escape puts the keyboard back
 * where it was: on the menu's button when a menu item asked, on the control
 * itself otherwise. A form opened by a plain button does the same, as a dialog
 * on a wide window and as a bottom sheet on a phone.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { RowMenu } from "@/components/ui/row-menu";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { Switch } from "@/components/ui/switch";

import { renderWithApp } from "../../../../tests/browser/render";

const question = () => document.querySelector('[role="alertdialog"]');
const focused = () => document.activeElement?.getAttribute("aria-label");

function SwitchThatAsks() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Switch
        checked
        aria-label="Backups"
        onCheckedChange={() => setOpen(true)}
      />
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Turn off?"
        body="Deletes them."
        confirmLabel="Turn off"
        onConfirm={() => {}}
      />
    </>
  );
}

function ButtonThatOpensAForm() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button aria-label="Add" onClick={() => setOpen(true)} />
      <ResponsiveSheet open={open} onOpenChange={setOpen} title="New entry">
        <input aria-label="Name" />
      </ResponsiveSheet>
    </>
  );
}

const form = () => document.querySelector('[role="dialog"]');

describe("focus after a form is closed", () => {
  it.each([
    ["dialog", 1280],
    ["bottom sheet", 390],
  ])("returns to the button that opened the %s", async (_, width) => {
    await page.viewport(width, 844);
    const { screen } = await renderWithApp(<ButtonThatOpensAForm />);
    screen.container.querySelector("button")!.focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => !!form()?.contains(document.activeElement))
      .toBe(true);
    await userEvent.keyboard("{Escape}");
    await expect.poll(form).toBeNull();
    await expect.poll(focused).toBe("Add");
  });
});

describe("focus after a question is closed", () => {
  it("returns to the button of the menu that asked", async () => {
    const { screen } = await renderWithApp(
      <RowMenu
        label="Menu for Laptop"
        slot="t"
        remove={{
          label: "Revoke",
          title: "Revoke?",
          body: "It stops working.",
          onConfirm: () => {},
        }}
      />,
    );
    const button = screen.container.querySelector("button")!;
    for (const close of ["{Escape}", "{Enter}"]) {
      button.focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .poll(() => document.activeElement?.getAttribute("role"))
        .toBe("menuitem");
      await userEvent.keyboard("{Enter}");
      await expect.poll(question).not.toBeNull();
      // The menu is gone for good, its closing animation included.
      await expect
        .poll(() => document.querySelector('[role="menu"]'))
        .toBeNull();
      // Cancel holds the focus, so Enter answers with it.
      await expect
        .poll(() => question()!.contains(document.activeElement))
        .toBe(true);
      await userEvent.keyboard(close);
      await expect.poll(question).toBeNull();
      await expect.poll(focused).toBe("Menu for Laptop");
    }
  });

  it("returns to a switch that asked", async () => {
    const { screen } = await renderWithApp(<SwitchThatAsks />);
    screen.container.querySelector<HTMLElement>('[role="switch"]')!.focus();
    await userEvent.keyboard(" ");
    await expect.poll(question).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(question).toBeNull();
    await expect.poll(focused).toBe("Backups");
  });
});
