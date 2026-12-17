/**
 * The rebind nudge's send: a silent background push with one custom key and
 * nothing else, recorded before it goes, only on a server that can use it.
 * Which devices it picks is proved against Postgres in
 * `tests/integration/push-relay-rebind-nudge.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  createWake: vi.fn(),
  send: vi.fn(),
  record: vi.fn(),
  ctx: vi.fn(),
  order: [] as string[],
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    device: { findMany: mocks.findMany },
    pushWake: { create: mocks.createWake },
  },
}));
vi.mock("@/lib/notifications/senders/apns", () => ({
  sendApnsRawPush: mocks.send,
}));
vi.mock("@/lib/notifications/senders/push-attempt-record", () => ({
  recordPushAttempt: mocks.record,
}));
vi.mock("@/lib/push-relay/route-device", () => ({
  loadPushContext: mocks.ctx,
}));

import {
  NUDGE_INTERVAL_MS,
  NUDGE_KIND,
  NUDGE_PARALLEL,
  nudgeWhere,
  runRelayRebindNudge,
} from "../rebind-nudge";

const NOW = new Date("2026-12-08T12:00:00Z");
const DEVICE = {
  id: "dev-1",
  userId: "user-1",
  apnsToken: "ab".repeat(32),
  apnsEnvironment: "production",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.order.length = 0;
  vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
  mocks.ctx.mockResolvedValue({
    apnsConfigured: true,
    registration: { instanceId: "inst-1", state: "active" },
  });
  mocks.findMany.mockResolvedValue([DEVICE]);
  mocks.createWake.mockImplementation(async () => {
    mocks.order.push("ledger");
  });
  mocks.send.mockImplementation(async () => {
    mocks.order.push("send");
    return { ok: true, status: 200 };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the rebind nudge", () => {
  it("is a background push at priority 5 with one key and no alert", async () => {
    const facts = await runRelayRebindNudge(NOW);
    expect(facts).toEqual({ candidates: 1, sent: 1, failed: 0 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const input = mocks.send.mock.calls[0]![0];
    expect(input).toMatchObject({
      deviceToken: DEVICE.apnsToken,
      environment: "production",
      pushType: "background",
      priority: 5,
    });
    expect(input.payload).toEqual({
      aps: { "content-available": 1 },
      hl: "rebind",
    });
    expect(input.payload.aps).not.toHaveProperty("alert");
    expect(input.payload.aps).not.toHaveProperty("sound");
    expect(input.payload.aps).not.toHaveProperty("badge");
    expect(mocks.record).toHaveBeenCalledWith({
      userId: "user-1",
      channel: "APNS",
      eventType: NUDGE_KIND,
      result: "ok",
      reason: null,
    });
  });

  it("sends a sandbox token to the sandbox", async () => {
    mocks.findMany.mockResolvedValue([
      { ...DEVICE, apnsEnvironment: "sandbox" },
    ]);
    await runRelayRebindNudge(NOW);
    expect(mocks.send.mock.calls[0]![0].environment).toBe("sandbox");
  });

  it("writes the ledger row before the push goes out", async () => {
    await runRelayRebindNudge(NOW);
    expect(mocks.order).toEqual(["ledger", "send"]);
    expect(mocks.createWake).toHaveBeenCalledWith({
      data: { deviceId: "dev-1", kind: NUDGE_KIND, createdAt: NOW },
    });
  });

  it("selects only consenting devices with a lost binding and no nudge in the last day", () => {
    const where = nudgeWhere(NOW);
    expect(where.relayBoundAt).toBeNull();
    expect(where.apnsToken).toEqual({ not: null });
    expect(where.liveActivityConsentVersion).toEqual({ not: null });
    expect(where.relayState).toEqual({ in: ["none", "rebind_needed"] });
    expect(where.pushWakes).toEqual({
      none: {
        kind: NUDGE_KIND,
        createdAt: { gt: new Date(NOW.getTime() - NUDGE_INTERVAL_MS) },
      },
    });
  });

  it("records a refusal and deletes nothing", async () => {
    mocks.send.mockResolvedValueOnce({
      ok: false,
      status: 400,
      reason: "BadDeviceToken",
    });
    expect(await runRelayRebindNudge(NOW)).toEqual({
      candidates: 1,
      sent: 0,
      failed: 1,
    });
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({ result: "error", reason: "BadDeviceToken" }),
    );
  });

  it("sends in parallel groups and stops once APNs is unreachable for a whole group", async () => {
    const devices = Array.from({ length: NUDGE_PARALLEL * 2 + 5 }, (_, i) => ({
      ...DEVICE,
      id: `dev-${i}`,
    }));
    mocks.findMany.mockResolvedValue(devices);
    let inFlight = 0;
    let peak = 0;
    mocks.send.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { ok: false, reason: "apns_timeout" };
    });
    expect(await runRelayRebindNudge(NOW)).toEqual({
      candidates: devices.length,
      sent: 0,
      failed: NUDGE_PARALLEL,
    });
    expect(peak).toBe(NUDGE_PARALLEL);
    // The devices left for the next pass spent nothing of their daily nudge.
    expect(mocks.createWake).toHaveBeenCalledTimes(NUDGE_PARALLEL);
  });

  it("goes on past a group of device refusals", async () => {
    const devices = Array.from({ length: NUDGE_PARALLEL + 3 }, (_, i) => ({
      ...DEVICE,
      id: `dev-${i}`,
    }));
    mocks.findMany.mockResolvedValue(devices);
    mocks.send.mockResolvedValue({
      ok: false,
      status: 400,
      reason: "BadDeviceToken",
    });
    expect(await runRelayRebindNudge(NOW)).toEqual({
      candidates: devices.length,
      sent: 0,
      failed: devices.length,
    });
  });

  it("does nothing without the Live Activity switch, an own key or a routing relay", async () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "");
    expect((await runRelayRebindNudge(NOW)).candidates).toBe(0);
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");

    mocks.ctx.mockResolvedValueOnce({
      apnsConfigured: false,
      registration: { instanceId: "inst-1", state: "active" },
    });
    expect((await runRelayRebindNudge(NOW)).candidates).toBe(0);

    mocks.ctx.mockResolvedValueOnce({
      apnsConfigured: true,
      registration: null,
    });
    expect((await runRelayRebindNudge(NOW)).candidates).toBe(0);

    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
