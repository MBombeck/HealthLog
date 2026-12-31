/**
 * A refusal in a long sheet has to be seen: it mounts at the end of the form,
 * below what the reader sees, and is scrolled into view. An alert that is
 * there when the sheet opens moves nothing.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { ResponsiveSheet } from "@/components/ui/responsive-sheet";

import { renderWithApp } from "../../../../tests/browser/render";

function LongForm({ refusedAlready = false }: { refusedAlready?: boolean }) {
  const [refused, setRefused] = useState(refusedAlready);
  return (
    <ResponsiveSheet
      open
      onOpenChange={() => {}}
      title="Long form"
      footer={
        <button type="button" onClick={() => setRefused(true)}>
          Send
        </button>
      }
    >
      <div style={{ height: 3000, flexShrink: 0 }}>Fields</div>
      {refused ? <p role="alert">Nobody has this name.</p> : null}
    </ResponsiveSheet>
  );
}

const body = () =>
  document.querySelector<HTMLElement>('[data-slot="responsive-sheet-body"]')!;

describe("an alert in a long sheet", () => {
  it("comes into view when a press on the footer was refused", async () => {
    const { screen } = await renderWithApp(<LongForm />);
    expect(body().scrollTop).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const alert = screen.getByRole("alert");
    await expect
      .poll(() => alert.element().getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(body().getBoundingClientRect().bottom);
  });

  it("does not move a sheet that opens with one", async () => {
    await renderWithApp(<LongForm refusedAlready />);
    await new Promise((done) => setTimeout(done, 200));
    expect(body().scrollTop).toBe(0);
  });
});
