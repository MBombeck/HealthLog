import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A refused `setWebhook` names Telegram's reason as one of a closed set of
 * codes. Telegram's own `description` is free text that varies in case and
 * wording, so the match is case-insensitive and keyed on the stable phrase,
 * and anything unrecognised stays the generic refusal. The raw text never
 * leaves `setTelegramWebhook`: only the code does.
 */

const reply = vi.hoisted(() => ({
  body: { ok: true, result: true } as Record<string, unknown>,
  status: 200,
}));

vi.mock("@/lib/safe-fetch", () => ({
  safeFetch: async () =>
    new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    }),
}));

import { setTelegramWebhook } from "@/lib/telegram";

function refuse(description: string, errorCode = 400) {
  reply.status = errorCode;
  reply.body = { ok: false, error_code: errorCode, description };
}

async function refusalFor(description: string, errorCode?: number) {
  refuse(description, errorCode);
  return setTelegramWebhook(
    "token",
    "https://health.example/api/telegram/webhook",
    "test-value",
  );
}

beforeEach(() => {
  reply.status = 200;
  reply.body = { ok: true, result: true };
});

describe("setTelegramWebhook names Telegram's reason", () => {
  it("accepts a registered webhook", async () => {
    expect(
      await setTelegramWebhook(
        "token",
        "https://health.example/api/telegram/webhook",
        "test-value",
      ),
    ).toEqual({ ok: true });
  });

  it.each([
    "Bad Request: bad webhook: Failed to resolve host: Name or service not known",
    "bad webhook: failed to RESOLVE HOST: no address associated with hostname",
    "Bad Request: bad webhook: Name or service not known",
  ])("an unresolvable host is hostUnresolved (%s)", async (description) => {
    expect(await refusalFor(description)).toEqual({
      ok: false,
      reason: "telegram.webhook.hostUnresolved",
    });
  });

  it.each([
    "Bad Request: bad webhook: IP address 192.168.1.10 is reserved",
    "bad webhook: ip address fd00::1 IS RESERVED",
  ])(
    "a private or reserved address is privateAddress (%s)",
    async (description) => {
      expect(await refusalFor(description)).toEqual({
        ok: false,
        reason: "telegram.webhook.privateAddress",
      });
    },
  );

  it.each([
    "Bad Request: bad webhook: SSL error {error:0A000086:SSL routines::certificate verify failed}",
    "bad webhook: tls handshake failed",
    "Bad Request: bad webhook: Certificate has expired",
  ])("a TLS or certificate problem is tls (%s)", async (description) => {
    expect(await refusalFor(description)).toEqual({
      ok: false,
      reason: "telegram.webhook.tls",
    });
  });

  it("an invalid bot token is invalidToken, by status as well as by text", async () => {
    expect(await refusalFor("Unauthorized", 401)).toEqual({
      ok: false,
      reason: "telegram.webhook.invalidToken",
    });
    expect(await refusalFor("unauthorized")).toEqual({
      ok: false,
      reason: "telegram.webhook.invalidToken",
    });
    expect(await refusalFor("Not Found", 404)).toEqual({
      ok: false,
      reason: "telegram.webhook.invalidToken",
    });
  });

  it.each([
    "Bad Request: bad webhook: Webhook can be set up only on ports 80, 88, 443 or 8443",
    "bad webhook: webhook can be set up only on PORT 80, 88, 443 or 8443",
  ])(
    "a port Telegram does not serve is portNotAllowed (%s)",
    async (description) => {
      expect(await refusalFor(description)).toEqual({
        ok: false,
        reason: "telegram.webhook.portNotAllowed",
      });
    },
  );

  it.each([
    "Bad Request: bad webhook: HTTPS url must be provided for webhook",
    "Too Many Requests: retry after 5",
    "",
  ])("anything else stays registrationFailed (%s)", async (description) => {
    expect(await refusalFor(description)).toEqual({
      ok: false,
      reason: "telegram.webhook.registrationFailed",
    });
  });

  // A timeout, a dropped connection or a proxy's page carries no Telegram
  // error code: it says nothing about the address, so it names no reason.
  it("an answer without Telegram's error code names no reason", async () => {
    reply.status = 502;
    reply.body = {} as Record<string, unknown>;
    const result = await setTelegramWebhook(
      "token",
      "https://health.example/api/telegram/webhook",
      "test-value",
    );
    expect(result).toEqual({ ok: false, reason: null });
  });
});
