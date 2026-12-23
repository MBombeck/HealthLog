/**
 * An outage of the push service is not the channel's failure.
 *
 * Five failed sends in a row, two and a half hours apart at the latest,
 * switched Web Push off for the person in every browser, also when Google or
 * Mozilla was down for everybody. The sender says which failures are the
 * push service's: it did not answer, answered `5xx`, or asked to slow down.
 * A refusal of this server's request (`400`, `401`, `403`, `413`) still
 * counts, and so does an error on this side.
 */
import { createECDH, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as webpush from "web-push";

const { safeFetchMock, vapid, subscriptions } = vi.hoisted(() => ({
  safeFetchMock: vi.fn(),
  vapid: { subject: "mailto:operator@example.test" } as Record<string, string>,
  subscriptions: [] as Array<Record<string, string>>,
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
  prisma: { pushSubscription: { findMany: async () => subscriptions } },
}));
vi.mock("@/lib/notifications/gone-registrations", () => ({
  forgetGoneRegistrations: async () => true,
}));
vi.mock("@/lib/crypto", () => ({
  decrypt: (v: string) => {
    if (v === "unreadable") throw new Error("unknown key id");
    return v;
  },
  encrypt: (v: string) => v,
}));
vi.mock("@/lib/notifications/vapid-config", () => ({
  getVapidConfig: async () => vapid,
}));

import { sendViaWebPush } from "../web-push";

function subscribe(id: string) {
  subscriptions.push({
    id,
    endpoint: `https://push.example.test/${id}`,
    p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  });
}

const send = () =>
  sendViaWebPush("user-1", {
    userId: "user-1",
    eventType: "MOOD_REMINDER",
    title: "T",
    message: "M",
  } as Parameters<typeof sendViaWebPush>[1]);

const failure = (kind: string) => Object.assign(new Error(kind), { kind });

beforeEach(() => {
  safeFetchMock.mockReset();
  subscriptions.length = 0;
  Object.assign(vapid, webpush.generateVAPIDKeys());
  subscribe("a");
});

describe("which Web Push failures are the push service's", () => {
  it.each([500, 502, 503, 504, 429, 408])("answer %i", async (code) => {
    safeFetchMock.mockResolvedValue({ status: code });
    expect(await send()).toMatchObject({
      ok: false,
      hardReject: false,
      statusCode: code,
      serviceOutage: true,
    });
  });

  it.each(["network", "timeout"])("no answer: %s", async (kind) => {
    safeFetchMock.mockRejectedValue(failure(kind));
    expect(await send()).toMatchObject({ ok: false, serviceOutage: true });
  });

  it.each([400, 401, 403, 413])("not answer %i", async (code) => {
    safeFetchMock.mockResolvedValue({ status: code });
    expect((await send()).serviceOutage).not.toBe(true);
  });

  it("not an address that resolves into a private network", async () => {
    safeFetchMock.mockRejectedValue(failure("private_host"));
    expect((await send()).serviceOutage).not.toBe(true);
  });

  it("not a subscription this server cannot read", async () => {
    subscriptions[0].auth = "unreadable";
    expect((await send()).serviceOutage).not.toBe(true);
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("an outage for one browser beside a refusal for another", async () => {
    subscribe("b");
    safeFetchMock
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ status: 403 });
    expect((await send()).serviceOutage).toBe(true);
  });
});
