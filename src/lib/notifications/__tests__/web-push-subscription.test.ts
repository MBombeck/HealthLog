import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  noteWebPushAccount,
  noteWebPushSignedOut,
  restoreWebPush,
  saveWebPushSubscription,
  unsubscribeWebPush,
} from "../web-push-subscription";

const unsubscribe = vi.fn(async () => true);
const subscription = {
  endpoint: "https://push.example.test/abc",
  toJSON: () => ({
    endpoint: "https://push.example.test/abc",
    keys: { p256dh: "k", auth: "a" },
  }),
  unsubscribe,
};
const fetchMock = vi.fn();
let held: typeof subscription | null = subscription;
let stored: Map<string, string>;

beforeEach(() => {
  unsubscribe.mockClear();
  fetchMock.mockReset().mockImplementation(async () => Response.json({}));
  held = subscription;
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { PushManager: class {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: { getSubscription: async () => held },
      }),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("unsubscribeWebPush", () => {
  it("keeps the browser's subscription when the server refused to drop its row", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ data: null, error: "no" }, { status: 500 }),
    );
    await expect(unsubscribeWebPush()).rejects.toThrow();
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("drops both when the server agreed", async () => {
    await unsubscribeWebPush();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

/** Switch push on in this browser as `accountId`, as Browser Push does. */
async function subscribeAs(accountId: string): Promise<void> {
  await noteWebPushAccount(accountId);
  const registration = await navigator.serviceWorker.getRegistration();
  const current = await registration?.pushManager.getSubscription();
  if (current) await saveWebPushSubscription(current);
  fetchMock.mockClear();
}

describe("restoreWebPush", () => {
  it("stores this browser again, and never fails its caller", async () => {
    await subscribeAs("a");
    await restoreWebPush();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(restoreWebPush()).resolves.toBeUndefined();
  });

  it("leaves a subscription another account made alone", async () => {
    await subscribeAs("a");
    noteWebPushSignedOut();
    await noteWebPushAccount("b");
    await restoreWebPush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("noteWebPushAccount", () => {
  it("stores the subscription again once the same account signs back in", async () => {
    await subscribeAs("a");
    // A password change on another device: the server dropped the row and the
    // session here, and the shell went to the sign-in page.
    noteWebPushSignedOut();
    await noteWebPushAccount("a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    await noteWebPushAccount("a");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tries again on the next load when the server could not answer", async () => {
    await subscribeAs("a");
    noteWebPushSignedOut();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await noteWebPushAccount("a");
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ data: null, error: "no" }, { status: 503 }),
    );
    await noteWebPushAccount("a");
    await noteWebPushAccount("a");
    await noteWebPushAccount("a");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("sends nothing while a session goes on, or without a subscription", async () => {
    await noteWebPushAccount("a");
    held = null;
    noteWebPushSignedOut();
    await noteWebPushAccount("a");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives an older subscription to the session that goes on, not to a new sign-in", async () => {
    await noteWebPushAccount("a");
    noteWebPushSignedOut();
    await noteWebPushAccount("a");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    stored.clear();
    fetchMock.mockClear();
    noteWebPushSignedOut();
    await noteWebPushAccount("b");
    await noteWebPushAccount("b");
    await restoreWebPush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
