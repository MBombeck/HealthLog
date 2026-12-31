import { useState } from "react";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../../tests/browser/render";
import { CoachHero } from "../coach-hero";
import { CoachInput } from "../coach-input";

function NewConversation() {
  const [value, setValue] = useState("");
  return (
    // What a phone held sideways leaves between the top bar and the tab bar.
    <div style={{ display: "flex", height: 210 }}>
      <CoachHero
        composer={
          <CoachInput value={value} onChange={setValue} onSubmit={() => {}} />
        }
      />
    </div>
  );
}

/** The browser follows the caret, and Send sits a row below it. */
it("keeps Send in view while a long first question is typed", async () => {
  await page.viewport(568, 320);
  const { screen } = await renderWithApp(<NewConversation />);
  await userEvent.click(screen.getByRole("textbox"));
  const scroller = document.querySelector('[data-slot="coach-hero-scroller"]')!;
  const send = screen.getByRole("button", { name: "Send" }).element();
  for (let line = 1; line <= 7; line += 1) {
    await userEvent.keyboard(`Line ${line}{Shift>}{Enter}{/Shift}`);
  }
  await expect
    .poll(
      () =>
        scroller.getBoundingClientRect().bottom -
        send.getBoundingClientRect().bottom,
    )
    .toBeGreaterThanOrEqual(8);
});
