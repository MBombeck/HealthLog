import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../../tests/browser/render";
import {
  ExistingFactorReauthDialog,
  type ReauthMethod,
} from "../existing-factor-reauth-dialog";

async function open(method: ReauthMethod, pending = false) {
  const onProof = vi.fn();
  await renderWithApp(
    <ExistingFactorReauthDialog
      open
      onOpenChange={() => {}}
      methods={[method]}
      pending={pending}
      error={null}
      onProof={onProof}
    />,
  );
  await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
  return onProof;
}

describe("the re-proof dialog", () => {
  it.each([
    [
      "password",
      "open sesame",
      { method: "password", password: "open sesame" },
    ],
    ["totp", "123456", { method: "totp", code: "123456" }],
  ] as const)("confirms the %s on Enter", async (method, typed, proof) => {
    const onProof = await open(method);
    await userEvent.keyboard(`${typed}{Enter}`);
    expect(onProof).toHaveBeenCalledExactlyOnceWith(proof);
  });

  it("does nothing on Enter while the field is empty", async () => {
    const onProof = await open("password");
    await userEvent.keyboard("{Enter}");
    expect(onProof).not.toHaveBeenCalled();
  });

  it("does not send a second time while the first is running", async () => {
    const onProof = await open("password", true);
    await userEvent.keyboard("open sesame{Enter}");
    expect(onProof).not.toHaveBeenCalled();
  });
});
