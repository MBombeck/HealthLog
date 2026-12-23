/**
 * The owner's second factor: the passkey is the first offer only where the
 * page can create one. On plain http:// in a home network it cannot.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { FactorStep } from "@/components/onboarding/server/factor-step";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

const chosen = () =>
  document
    .querySelector("[data-slot='onboarding-choice'][data-checked='true']")
    ?.getAttribute("data-value");

describe("factor step", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers the passkey first on a secure page", async () => {
    stubFetch();
    await renderWithApp(<FactorStep />, { user: {} });
    await expect.poll(chosen).toBe("passkey");
  });

  it("offers the authenticator app first where passkeys cannot work", async () => {
    vi.stubGlobal("isSecureContext", false);
    stubFetch();
    await renderWithApp(<FactorStep />, { user: {} });
    await expect.poll(chosen).toBe("totp");
  });
});
