/**
 * The headers a Web Push leaves with, read from the real library.
 *
 * A dose reminder without `Urgency: high` may be held back by the push service
 * until a resting phone wakes, and without its own `TTL` it waits up to four
 * weeks for a phone that is switched off, then announces a dose long past.
 */
import { createECDH, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as webpush from "web-push";

const { safeFetchMock, vapid, subscription } = vi.hoisted(() => ({
  safeFetchMock: vi.fn(),
  vapid: { subject: "mailto:operator@example.test" } as Record<string, string>,
  subscription: {
    id: "s1",
    endpoint: "https://push.example.test/x",
  } as Record<string, string>,
}));

vi.mock("@/lib/safe-fetch", () => ({ safeFetch: safeFetchMock }));
vi.mock("@/lib/logging/context", () => ({
  getEvent: () => ({
    addWarning: vi.fn(),
    addExternalCall: vi.fn(),
    setError: vi.fn(),
    addMeta: vi.fn(),
  }),
}));
vi.mock("@/lib/notifications/senders/push-attempt-record", () => ({
  recordPushAttempt: vi.fn(),
  recordPushAttemptForPayload: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: { pushSubscription: { findMany: async () => [subscription] } },
}));
vi.mock("@/lib/crypto", () => ({
  decrypt: (v: string) => v,
  encrypt: (v: string) => v,
}));
vi.mock("@/lib/notifications/vapid-config", () => ({
  getVapidConfig: async () => vapid,
}));

import { sendViaWebPush } from "../web-push";

async function headersOf(payload: { eventType: string; urgent?: boolean }) {
  const res = await sendViaWebPush("user-1", {
    userId: "user-1",
    title: "T",
    message: "M",
    ...payload,
  } as Parameters<typeof sendViaWebPush>[1]);
  expect(res.ok).toBe(true);
  return new Headers(safeFetchMock.mock.calls[0]![1].headers);
}

beforeEach(() => {
  safeFetchMock.mockReset().mockResolvedValue({ ok: true, status: 201 });
  Object.assign(vapid, webpush.generateVAPIDKeys());
  const ecdh = createECDH("prime256v1");
  subscription.p256dh = ecdh.generateKeys().toString("base64url");
  subscription.auth = randomBytes(16).toString("base64url");
});

describe("Web Push urgency and lifetime", () => {
  it("sends a dose reminder at once and drops it after an hour", async () => {
    const headers = await headersOf({ eventType: "MEDICATION_REMINDER" });
    expect(headers.get("urgency")).toBe("high");
    expect(headers.get("ttl")).toBe("3600");
  });

  it("sends an urgent event at once and lets it wait for the phone", async () => {
    const headers = await headersOf({
      eventType: "SECURITY_ALERT",
      urgent: true,
    });
    expect(headers.get("urgency")).toBe("high");
    expect(Number(headers.get("ttl"))).toBeGreaterThan(24 * 3600);
  });

  it("leaves everything else at the normal urgency", async () => {
    const headers = await headersOf({ eventType: "MOOD_REMINDER" });
    expect(headers.get("urgency")).toBe("normal");
    expect(Number(headers.get("ttl"))).toBeGreaterThan(24 * 3600);
  });
});
