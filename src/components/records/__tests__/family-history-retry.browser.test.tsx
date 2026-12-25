/** A save whose answer was lost, tried again: the same entry, not a second. */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { FamilyHistoryForm } from "../family-history-form";

it("sends the retry under the first request's key", async () => {
  let attempts = 0;
  const api = stubFetch().on("POST", "/api/family-history", () => {
    attempts += 1;
    if (attempts === 1) throw new TypeError("Failed to fetch");
    return { status: 201, data: { id: "fh-1" } };
  });
  const { screen } = await renderWithApp(<FamilyHistoryForm />);
  await screen.getByRole("textbox", { name: "Condition" }).fill("Asthma");
  const save = screen.getByRole("button", { name: "Save" });
  await save.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await save.click();
  await expect.poll(() => attempts).toBe(2);
  const [first, second] = api
    .calls("POST", "/api/family-history")
    .map((request) => request.headers.get("Idempotency-Key"));
  expect(first).toBeTruthy();
  expect(second).toBe(first);
});
