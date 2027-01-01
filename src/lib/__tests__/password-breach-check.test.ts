import { afterEach, describe, expect, it, vi } from "vitest";

import { passwordBreachCheckEnabled } from "../password-breach-check";

afterEach(() => vi.unstubAllEnvs());

describe("passwordBreachCheckEnabled", () => {
  it.each([
    [undefined, true],
    ["", true],
    ["0", true],
    ["off", true],
    ["1", false],
    ["yes", false],
    // Somebody meant to switch it off: no request leaves the host.
    ["treu", false],
  ])("PASSWORD_BREACH_CHECK_DISABLED=%s", (value, enabled) => {
    vi.stubEnv("PASSWORD_BREACH_CHECK_DISABLED", value);
    expect(passwordBreachCheckEnabled()).toBe(enabled);
  });
});
