import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { hashToken } from "../hmac";
import { createHmac } from "node:crypto";

const TEST_HMAC_KEY = "test-hmac-key-for-unit-tests-32-chars-min";

beforeEach(() => {
  vi.stubEnv("API_TOKEN_HMAC_KEY", TEST_HMAC_KEY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("hashToken", () => {
  it("returns consistent hash for same token", () => {
    const token = "my-api-token-123";
    const hash1 = hashToken(token);
    const hash2 = hashToken(token);
    expect(hash1).toBe(hash2);
  });

  it("returns different hashes for different tokens", () => {
    const hash1 = hashToken("token-a");
    const hash2 = hashToken("token-b");
    expect(hash1).not.toBe(hash2);
  });

  it("returns a hex string of length 64", () => {
    const hash = hashToken("test-token");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("uses API_TOKEN_HMAC_KEY env var as the HMAC key", () => {
    const token = "test-token";
    const expected = createHmac("sha256", TEST_HMAC_KEY)
      .update(token)
      .digest("hex");
    expect(hashToken(token)).toBe(expected);
  });

  it("throws if API_TOKEN_HMAC_KEY is not set", () => {
    vi.stubEnv("API_TOKEN_HMAC_KEY", "");
    expect(() => hashToken("test")).toThrow(
      "API_TOKEN_HMAC_KEY env var must be set",
    );
  });

  it("throws if API_TOKEN_HMAC_KEY is shorter than 32 characters", () => {
    vi.stubEnv("API_TOKEN_HMAC_KEY", "short-key-31-characters-xxxxxxx");
    expect(() => hashToken("test")).toThrow(
      "API_TOKEN_HMAC_KEY must be at least 32 characters, got 31",
    );
  });

  it("accepts a key of exactly 32 characters", () => {
    const key32 = "exactly-32-characters-long-key-x";
    vi.stubEnv("API_TOKEN_HMAC_KEY", key32);
    expect(key32).toHaveLength(32);
    const expected = createHmac("sha256", key32).update("test").digest("hex");
    expect(hashToken("test")).toBe(expected);
  });
});
