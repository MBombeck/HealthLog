/**
 * A question that is answered with Cancel or Escape puts the keyboard back
 * where it was: on the menu's button when a menu item asked, on the control
 * itself otherwise.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { AccessRowMenu } from "@/components/settings/access-table";
import { ConfirmDialog } from "@/components/ui/confirm-button";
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

describe("focus after a question is closed", () => {
  it("returns to the button of the menu that asked", async () => {
    const { screen } = await renderWithApp(
      <AccessRowMenu
        label="Menu for Laptop"
        slot="t"
        revoke={{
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
