import { describe, expect, it } from "vitest";

import { isTokenExpired, tokenState } from "@/lib/auth/token-state";

const NOW = new Date("2026-12-22T12:00:00Z");

describe("tokenState", () => {
  it("reads a token without expiry as active", () => {
    expect(tokenState({ revoked: false, expiresAt: null }, NOW)).toBe("active");
  });

  it("reads a token as expired from the instant expiresAt is reached", () => {
    expect(tokenState({ revoked: false, expiresAt: NOW }, NOW)).toBe("expired");
    expect(
      tokenState(
        { revoked: false, expiresAt: new Date(NOW.getTime() + 1) },
        NOW,
      ),
    ).toBe("active");
  });

  it("lets a revoke win over expiry", () => {
    expect(
      tokenState(
        { revoked: true, expiresAt: new Date(NOW.getTime() - 1) },
        NOW,
      ),
    ).toBe("revoked");
  });

  it("agrees with the Bearer check on the boundary", () => {
    expect(isTokenExpired(NOW, NOW)).toBe(true);
    expect(isTokenExpired(null, NOW)).toBe(false);
  });
});
