/**
 * With the example file's text in `API_TOKEN_HMAC_KEY` the channel is send
 * only and names why, instead of registering a secret anybody can derive.
 */
import { afterEach, expect, it, vi } from "vitest";

const { setWebhook } = vi.hoisted(() => ({ setWebhook: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/telegram", () => ({
  setTelegramWebhook: setWebhook,
  isTelegramBotTokenRejected: vi.fn(async () => false),
}));

import { registerTelegramWebhook } from "@/lib/telegram-webhook-state";

afterEach(() => vi.unstubAllEnvs());

it("registers no webhook while the instance key is the example text", async () => {
  vi.stubEnv("APP_URL", "https://health.example.com");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "");
  vi.stubEnv("API_TOKEN_HMAC_KEY", "<generate with: openssl rand -hex 32>");
  expect(await registerTelegramWebhook("bot")).toEqual({
    state: "unreachable",
    reason: "telegram.webhook.exampleKey",
  });
  expect(setWebhook).not.toHaveBeenCalled();

  setWebhook.mockResolvedValue({ ok: true });
  vi.stubEnv("API_TOKEN_HMAC_KEY", "k".repeat(64));
  expect(await registerTelegramWebhook("bot")).toEqual({ state: "active" });
});
