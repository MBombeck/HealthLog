/**
 * The first screen of a fresh server, when the proof cookie does not stick:
 * the token was right, and the page must say what is in the way instead of
 * spinning on.
 */
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import RegisterPage from "../../../app/auth/register/page";

const STATUS = {
  registrationEnabled: true,
  sessionCookieSecure: true,
  setupRequired: true,
};

describe("owner setup", () => {
  it("names the dropped cookie after a right token, and stops waiting", async () => {
    const api = stubFetch()
      .on("GET", "/api/auth/me", { status: 401, error: "Unauthorized" })
      .on("GET", "/api/auth/registration-status", {
        data: { ...STATUS, setupProven: false },
      })
      .on("POST", "/api/auth/register/setup", { data: { proven: true } });
    const { screen } = await renderWithApp(<RegisterPage />, { user: null });
    await expect
      .poll(() => document.querySelector("#setup-token"))
      .toBeTruthy();
    await page
      .elementLocator(document.querySelector("#setup-token")!)
      .fill("the right token");
    await screen.getByRole("button", { name: "Continue" }).click();

    await expect
      .element(screen.getByTestId("insecure-transport-banner"))
      .toBeVisible();
    expect(document.querySelector("[aria-busy='true']")).toBeNull();
    expect(
      api.calls("POST", "/api/auth/register/setup")[0]?.body,
    ).toMatchObject({ clientTransport: { protocol: "http" } });
  });
});
