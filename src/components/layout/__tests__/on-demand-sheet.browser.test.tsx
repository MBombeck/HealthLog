/**
 * A sheet that loads with its first open: nothing is fetched while it is
 * closed, a failed load gives the open back and says so, and the next open
 * tries again.
 */
import { useState } from "react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Toaster } from "@/components/ui/sonner";

import { renderWithApp } from "../../../../tests/browser/render";

import { onDemandSheet } from "../on-demand-sheet";

afterEach(() => {
  toast.dismiss();
});

it("asks on open, survives a failure and opens on the next tap", async () => {
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error("gone"))
    .mockResolvedValue(({ open }: { open: boolean }) =>
      open ? <p>The sheet</p> : null,
    );
  const Sheet = onDemandSheet<{ open: boolean; onClose: () => void }>(
    load,
    (props) => props.onClose(),
  );
  function Page() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button aria-expanded={open} onClick={() => setOpen(true)}>
          Open
        </button>
        <Sheet open={open} onClose={() => setOpen(false)} />
        <Toaster />
      </>
    );
  }
  await renderWithApp(<Page />);
  const trigger = page.getByRole("button", { name: "Open" });
  expect(load).not.toHaveBeenCalled();

  await userEvent.click(trigger);
  await expect.element(page.getByText("Could not load")).toBeVisible();
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");

  await userEvent.click(trigger);
  await expect.element(page.getByText("The sheet")).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
});
