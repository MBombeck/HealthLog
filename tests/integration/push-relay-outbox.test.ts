/**
 * The relay outbox knows who is sending a row, which keys its envelope was
 * sealed for, and what became of an alert that had to wait.
 *
 * - One row is sent by one run at a time. A row an open request is sending
 *   is not due for the minute pass, and two passes over the same row make
 *   one request, so no answer is applied twice.
 * - An envelope opens only with the APNs token, the push key and the sender
 *   key it was sealed for. When one of them changed while the push waited,
 *   it does not go out: an alert is dropped with its reason, a silent push
 *   is owed again.
 * - An alert that waited writes its final outcome to `push_attempts` under
 *   the event it announced, and a pause that outlasts the alert drops it at
 *   once instead of reporting it as waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import {
  eventually,
  FakeRelay,
  RELAY_PUBLIC_KEY,
  RELAY_URL,
} from "./push-relay-fake";

type Handle = (url: string | URL, init?: RequestInit) => Promise<Response>;
const relay = vi.hoisted(() => ({
  current: null as null | {
    handle: (url: string | URL, init?: RequestInit) => Promise<Response>;
  },
}));
vi.mock("@/lib/safe-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/safe-fetch")>();
  return {
    ...actual,
    safeFetch: (url: string | URL, init?: RequestInit) => {
      if (!relay.current) throw new Error("no fake relay");
      return relay.current.handle(url, init);
    },
  };
});

import { getPrismaClient, truncateAllTables } from "./setup";
import {
  bindDevice,
  deviceBody,
  enableRelay,
  registerDevice,
} from "./push-relay-kit";

let fake: FakeRelay;

beforeEach(async () => {
  vi.stubEnv("PUSH_RELAY_URL", RELAY_URL);
  vi.stubEnv("PUSH_RELAY_KEYS", RELAY_PUBLIC_KEY);
  await truncateAllTables(getPrismaClient());
  fake = new FakeRelay();
  relay.current = fake;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Hold every `/v1/push` request until `release` is called. */
function holdPushes(): { arrived: () => number; release: () => void } {
  let release = () => {};
  let arrived = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handle: Handle = async (url, init) => {
    if (new URL(url.toString()).pathname === "/v1/push") {
      arrived += 1;
      await gate;
    }
    return fake.handle(url, init);
  };
  relay.current = { handle };
  return { arrived: () => arrived, release: () => release() };
}

async function maintenance() {
  const { runRelayMaintenance } = await import("@/lib/push-relay/maintenance");
  return runRelayMaintenance();
}

async function alert(userId: string, eventType = "MEDICATION_LOW_STOCK") {
  const { dispatchNotification } =
    await import("@/lib/notifications/dispatcher");
  return dispatchNotification({
    userId,
    eventType: eventType as "MEDICATION_LOW_STOCK",
    title: "T",
    message: "M",
  });
}

const deliveries = () =>
  getPrismaClient().pushRelayDelivery.findMany({
    orderBy: { createdAt: "asc" },
  });

/** Make every waiting row due now. */
const makeDue = () =>
  getPrismaClient().pushRelayDelivery.updateMany({
    where: { status: "pending" },
    data: { nextAttemptAt: new Date(Date.now() - 1000) },
  });

const attempts = (eventType: string) =>
  getPrismaClient().pushAttempt.findMany({
    where: { eventType },
    orderBy: { createdAt: "asc" },
    select: { result: true, reason: true },
  });

const pushCalls = () => fake.calls.filter((c) => c === "POST /v1/push").length;

describe("one run sends a row at a time", () => {
  it("keeps the minute pass off a row its own request is sending", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "a1".repeat(32));
    const held = holdPushes();
    const sending = alert(session.userId);
    await eventually(() => held.arrived() === 1);
    const pass = maintenance();
    // Give the pass the time to send, if it were going to.
    await Promise.race([pass, new Promise((r) => setTimeout(r, 1_500))]);
    held.release();
    await Promise.all([sending, pass]);
    expect(pushCalls()).toBe(1);
    expect(await deliveries()).toEqual([
      expect.objectContaining({ status: "accepted", attempts: 0 }),
    ]);
  });

  it("sends a due row once when two passes race for it", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "a2".repeat(32));
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    await alert(session.userId);
    await makeDue();
    const [row] = await deliveries();
    expect(row.attempts).toBe(1);
    const before = pushCalls();
    const held = holdPushes();
    const { attemptDeliveries } = await import("@/lib/push-relay/relay-send");
    const both = Promise.all([
      attemptDeliveries([row.id]),
      attemptDeliveries([row.id]),
    ]);
    await eventually(() => held.arrived() > 0);
    await new Promise((r) => setTimeout(r, 300));
    held.release();
    await both;
    expect(pushCalls() - before).toBe(1);
    expect((await deliveries())[0].attempts).toBe(2);
  });

  it("gives a due row to one of many runs that ask at once", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "a4".repeat(32));
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    await alert(session.userId);
    const { claimRows } = await import("@/lib/push-relay/relay-outbox");
    for (let round = 0; round < 5; round += 1) {
      await makeDue();
      const [row] = await deliveries();
      const got = await Promise.all(
        Array.from({ length: 12 }, () => claimRows([row.id])),
      );
      expect(got.flat()).toEqual([row.id]);
    }
  });

  it("picks a row up again when the process that sent it died", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "a3".repeat(32));
    const held = holdPushes();
    const sending = alert(session.userId);
    await eventually(() => held.arrived() === 1);
    const [row] = await deliveries();
    const lease = row.nextAttemptAt!.getTime() - Date.now();
    expect(lease).toBeGreaterThan(30_000);
    expect(lease).toBeLessThanOrEqual(60_000);
    held.release();
    await sending;
  });

  it("counts a device once when one batch reports it gone twice", async () => {
    const { instanceId } = await enableRelay();
    const prisma = getPrismaClient();
    for (const b of ["b1", "b2"]) {
      await bindDevice(instanceId, b.repeat(32));
    }
    const { deviceId, session } = await bindDevice(instanceId, "b3".repeat(32));
    // Two alerts wait for the same device.
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    await alert(session.userId);
    await alert(session.userId);
    await makeDue();
    fake.itemAnswer = () => ({ status: 410, error: "unregistered" });
    await maintenance();
    expect(await prisma.device.count({ where: { id: deviceId } })).toBe(0);
    const row = await prisma.pushRelayRegistration.findFirstOrThrow();
    expect(row.unregisteredCount).toBe(1);
    expect(row.deletionHoldUntil).toBeNull();
  });
});

describe("an envelope goes only to the keys it was sealed for", () => {
  async function waitingAlert(token: string) {
    const { instanceId } = await enableRelay();
    const bound = await bindDevice(instanceId, token);
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    await alert(bound.session.userId);
    expect(await deliveries()).toEqual([
      expect.objectContaining({ status: "pending" }),
    ]);
    fake.itemAnswer = null;
    fake.wire.length = 0;
    fake.apns.length = 0;
    return { instanceId, ...bound };
  }

  async function expectDropped() {
    await makeDue();
    await maintenance();
    expect(fake.wire).toEqual([]);
    expect(await deliveries()).toEqual([
      expect.objectContaining({ status: "dropped", reason: "keys_changed" }),
    ]);
  }

  it("drops an alert sealed for the APNs token the device had before", async () => {
    const token = "c1".repeat(32);
    const { instanceId, session } = await waitingAlert(token);
    const moved = deviceBody(instanceId, "c2".repeat(32));
    const res = await registerDevice(session, {
      ...moved.body,
      token: `device-${token.slice(0, 6)}`,
    });
    expect(res.data.push.relayState).toBe("bound");
    await expectDropped();
  });

  it("drops an alert sealed for the push key the device had before", async () => {
    const token = "c3".repeat(32);
    const { instanceId, session } = await waitingAlert(token);
    const fresh = deviceBody(instanceId, token).body.pushKey;
    const res = await registerDevice(session, {
      token: `device-${token.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: token,
      apnsEnvironment: "production",
      pushKey: fresh,
    });
    expect(res.data.push.relayState).toBe("bound");
    await expectDropped();
  });

  it("drops an alert sealed with a sender key rotated out in an emergency", async () => {
    await waitingAlert("c4".repeat(32));
    const { rotateSenderKey } = await import("@/lib/push-relay/sender-keys");
    expect(await rotateSenderKey()).toBe(true);
    await expectDropped();
  });

  it("still sends one sealed with the key the regular rollout replaced", async () => {
    await waitingAlert("c5".repeat(32));
    const prisma = getPrismaClient();
    const row = await prisma.pushEnvelopeKeys.findFirstOrThrow();
    const { generateX25519 } = await import("@/lib/push-relay/hpke");
    await prisma.pushEnvelopeKeys.updateMany({
      data: {
        senderPublicKey: generateX25519().publicKey.toString("base64url"),
        previousSenderPublicKey: row.senderPublicKey,
        previousRetiredAt: new Date(),
      },
    });
    await makeDue();
    await maintenance();
    expect((await deliveries())[0].status).toBe("accepted");
  });

  it("owes a silent push again instead of sending it to other keys", async () => {
    const { instanceId } = await enableRelay();
    const token = "c6".repeat(32);
    const { session, deviceId } = await bindDevice(instanceId, token);
    const prisma = getPrismaClient();
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    const { sendSealedIntakeSync } =
      await import("@/lib/push-relay/medication-pushes");
    const { loadPushContext, ROUTABLE_DEVICE_SELECT } =
      await import("@/lib/push-relay/route-device");
    await sendSealedIntakeSync(
      await prisma.device.findMany({
        where: { id: deviceId },
        select: ROUTABLE_DEVICE_SELECT,
      }),
      await loadPushContext(),
    );
    fake.itemAnswer = null;
    fake.wire.length = 0;
    const res = await registerDevice(session, {
      token: `device-${token.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: token,
      apnsEnvironment: "production",
      pushKey: deviceBody(instanceId, token).body.pushKey,
    });
    expect(res.data.push.relayState).toBe("bound");
    const [row] = await deliveries();
    await makeDue();
    const { attemptDeliveries } = await import("@/lib/push-relay/relay-send");
    const summary = await attemptDeliveries([row.id]);
    expect(summary.byRef[row.ref]).toBe("owed");
    expect(fake.wire).toEqual([]);
    const owed = await prisma.pushDataChange.findUniqueOrThrow({
      where: { deviceId },
    });
    expect(owed.intakeSyncOwedAt).not.toBeNull();
  });
});

describe("an alert that waited tells the attempt ledger how it ended", () => {
  // An event the app has no template for travels as `REMINDER`; the ledger
  // names the event itself, which is what the once-a-day jobs look for.
  const EVENT = "COACH_NUDGE";

  it("writes ok once the relay took it after a pause", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "d1".repeat(32));
    const prisma = getPrismaClient();
    await prisma.pushRelayRegistration.updateMany({
      data: { pausedUntil: new Date(Date.now() + 120_000) },
    });
    await alert(session.userId, EVENT);
    await eventually(async () => (await attempts(EVENT)).length === 1);
    expect(await attempts(EVENT)).toEqual([
      { result: "skipped", reason: "relay_waiting" },
    ]);
    await prisma.pushRelayRegistration.updateMany({
      data: { pausedUntil: null },
    });
    await makeDue();
    await maintenance();
    await eventually(async () => (await attempts(EVENT)).length === 2);
    expect((await attempts(EVENT))[1]).toEqual({ result: "ok", reason: null });
  });

  it("writes the error once a waiting alert reached its deadline", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "d2".repeat(32));
    fake.itemAnswer = () => ({ status: 503, error: "apns_unavailable" });
    await alert(session.userId, EVENT);
    await eventually(async () => (await attempts(EVENT)).length === 1);
    await getPrismaClient().pushRelayDelivery.updateMany({
      data: {
        expiresAt: new Date(Date.now() - 1000),
        nextAttemptAt: new Date(Date.now() - 1000),
      },
    });
    await maintenance();
    await eventually(async () => (await attempts(EVENT)).length === 2);
    expect((await attempts(EVENT))[1]).toEqual({
      result: "error",
      reason: "relay_item_failed:deadline",
    });
  });

  it("writes one row for an alert the relay takes at once", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "d3".repeat(32));
    await alert(session.userId, EVENT);
    await eventually(async () => (await attempts(EVENT)).length === 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(await attempts(EVENT)).toEqual([{ result: "ok", reason: null }]);
  });

  it("drops an alert at once when the pause outlasts it", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "d4".repeat(32));
    await getPrismaClient().pushRelayRegistration.updateMany({
      data: { pausedUntil: new Date(Date.now() + 20 * 60_000) },
    });
    await alert(session.userId, EVENT);
    expect(await deliveries()).toEqual([
      expect.objectContaining({ status: "dropped", reason: "deadline" }),
    ]);
    await eventually(async () => (await attempts(EVENT)).length === 1);
    expect(await attempts(EVENT)).toEqual([
      { result: "error", reason: "relay_item_failed:deadline" },
    ]);
    const channel =
      await getPrismaClient().notificationChannel.findFirstOrThrow({
        where: { userId: session.userId, type: "APNS" },
      });
    expect(channel.consecutiveFailures).toBe(0);
  });
});
