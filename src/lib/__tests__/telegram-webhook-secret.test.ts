import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { telegramWebhookSecret } from "@/lib/telegram-webhook-secret";

/** What Telegram accepts as `secret_token`. */
const TELEGRAM_ACCEPTS = /^[A-Za-z0-9_-]{1,256}$/;

describe("telegramWebhookSecret", () => {
  beforeEach(() => {
    vi.stubEnv("API_TOKEN_HMAC_KEY", "a".repeat(64));
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("uses the operator's value when Telegram accepts it", () => {
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "Own_value-1");
    expect(telegramWebhookSecret()).toBe("Own_value-1");
  });

  it("derives a stable value without one, that follows the instance key", () => {
    const derived = telegramWebhookSecret();
    expect(derived).toMatch(TELEGRAM_ACCEPTS);
    expect(telegramWebhookSecret()).toBe(derived);
    expect(derived).not.toContain("a".repeat(64));
    vi.stubEnv("API_TOKEN_HMAC_KEY", "b".repeat(64));
    expect(telegramWebhookSecret()).not.toBe(derived);
  });

  it.each(["base64+/value==", "with space", "x".repeat(257)])(
    "derives one in place of a value Telegram refuses (%s)",
    (value) => {
      vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", value);
      expect(telegramWebhookSecret()).toMatch(TELEGRAM_ACCEPTS);
      expect(telegramWebhookSecret()).not.toBe(value);
    },
  );

  it("derives nothing from the example file's public text", () => {
    vi.stubEnv("API_TOKEN_HMAC_KEY", "<generate with: openssl rand -hex 32>");
    expect(telegramWebhookSecret()).toBeNull();
  });

  it("refuses to derive from a missing instance key", () => {
    vi.stubEnv("API_TOKEN_HMAC_KEY", "");
    expect(() => telegramWebhookSecret()).toThrow(/API_TOKEN_HMAC_KEY/);
  });
});
