import { useState } from "react";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import { EmergencyContactsField } from "../emergency-contacts-field";

/** The field as the form holds it, with the stored text readable beside it. */
function Harness({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  return (
    <>
      <EmergencyContactsField
        value={text}
        disabled={false}
        onChange={setText}
      />
      <output data-testid="stored">{JSON.stringify(text)}</output>
      <button type="button" onClick={() => setText("River 0170 7654321")}>
        Elsewhere
      </button>
    </>
  );
}

describe("<EmergencyContactsField>", () => {
  it("adds a contact below free text and leaves that text as it was", async () => {
    const { screen } = await renderWithApp(
      <Harness initial={"call the neighbours first, 12 of them"} />,
    );
    const stored = screen.getByTestId("stored");
    await screen.getByRole("button", { name: "Add contact" }).click();
    // The new row takes the focus, so typing starts at once.
    const names = screen.getByLabelText("Name");
    await expect.element(names.nth(1)).toHaveFocus();
    await userEvent.keyboard("Sam Doe");
    await screen.getByLabelText("Relation").nth(1).fill("brother");
    await screen.getByLabelText("Phone").nth(1).fill("+49 170 0000000");
    await expect
      .element(stored)
      .toHaveTextContent(
        JSON.stringify(
          "call the neighbours first, 12 of them\nSam Doe (brother), +49 170 0000000",
        ),
      );

    await screen.getByRole("button", { name: "Remove contact" }).nth(0).click();
    await expect
      .element(stored)
      .toHaveTextContent(JSON.stringify("Sam Doe (brother), +49 170 0000000"));
  });

  it("reads a value that came from elsewhere anew", async () => {
    const { screen } = await renderWithApp(<Harness initial="" />);
    await screen.getByLabelText("Name").fill("Sam");
    await screen.getByRole("button", { name: "Elsewhere" }).click();
    await expect.element(screen.getByLabelText("Name")).toHaveValue("River");
    await expect
      .element(screen.getByLabelText("Phone"))
      .toHaveValue("0170 7654321");
  });
});
