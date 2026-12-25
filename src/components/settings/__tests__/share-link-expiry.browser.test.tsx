/** The expiry of a new share link: typed over freely, refused above the cap. */
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { ShareLinkCreateForm } from "../share-link-create-form";

it("takes a new number of days and marks one above ninety", async () => {
  stubFetch();
  const { screen } = await renderWithApp(<ShareLinkCreateForm />);
  const expiry =
    screen.container.querySelector<HTMLInputElement>("#share-expiry")!;

  await userEvent.clear(expiry);
  await userEvent.type(expiry, "120");
  expect(expiry.value).toBe("120");
  await expect.element(expiry).toHaveAttribute("aria-invalid", "true");

  await userEvent.clear(expiry);
  await userEvent.type(expiry, "30");
  expect(expiry.value).toBe("30");
  await expect.element(expiry).not.toHaveAttribute("aria-invalid");
});
