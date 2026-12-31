import { describe, expect, it } from "vitest";

import { isTokenExpired, tokenState } from "@/lib/auth/token-state";

const NOW = new Date("2026-12-22T12:00:00Z");
const ingest = { revoked: false, permissions: ["measurements:write"] };
const signIn = { revoked: false, permissions: ["*"] };

describe("tokenState", () => {
  it("reads an integration token without expiry as active", () => {
    expect(tokenState({ ...ingest, expiresAt: null }, NOW)).toBe("active");
  });

  it("never reads a missing date as valid on a token that must expire", () => {
    for (const permissions of [
      ["*"],
      ["health:read"],
      ["health:read", "health:write"],
      ["fhir:read"],
      ["health-connect:write"],
      ["measurements:write", "*"],
      [],
    ]) {
      expect(
        tokenState({ revoked: false, permissions, expiresAt: null }, NOW),
        permissions.join(),
      ).toBe("expired");
    }
  });

  it("reads a token as expired from the instant expiresAt is reached", () => {
    for (const token of [ingest, signIn]) {
      expect(tokenState({ ...token, expiresAt: NOW }, NOW)).toBe("expired");
      expect(
        tokenState({ ...token, expiresAt: new Date(NOW.getTime() + 1) }, NOW),
      ).toBe("active");
    }
  });

  it("lets a revoke win over expiry, and over having none", () => {
    for (const expiresAt of [new Date(NOW.getTime() - 1), null]) {
      expect(tokenState({ ...ingest, revoked: true, expiresAt }, NOW)).toBe(
        "revoked",
      );
    }
  });

  it("agrees with the Bearer check on the boundary", () => {
    expect(isTokenExpired({ ...ingest, expiresAt: NOW }, NOW)).toBe(true);
    expect(isTokenExpired({ ...ingest, expiresAt: null }, NOW)).toBe(false);
  });
});
