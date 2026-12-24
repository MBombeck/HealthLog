import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { restoreWebPush, unsubscribeWebPush } from "../web-push-subscription";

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

beforeEach(() => {
  unsubscribe.mockClear();
  fetchMock.mockReset().mockImplementation(async () => Response.json({}));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { PushManager: class {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: { getSubscription: async () => subscription },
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

describe("restoreWebPush", () => {
  it("stores this browser again, and never fails its caller", async () => {
    await restoreWebPush();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(restoreWebPush()).resolves.toBeUndefined();
  });
});
