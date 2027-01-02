/**
 * Whatever the relay answers a push with, the send comes back, the push is
 * one row that ends, the phone gets it at most once and the person's iPhone
 * channel stays on. And a push that an older version left waiting goes out
 * after the update.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { FakeRelay, RELAY_PUBLIC_KEY, RELAY_URL } from "./push-relay-fake";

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
import { bindDevice, enableRelay } from "./push-relay-kit";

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

async function alert(userId: string) {
  const { dispatchNotification } =
    await import("@/lib/notifications/dispatcher");
  return dispatchNotification({
    userId,
    eventType: "MEDICATION_LOW_STOCK",
    title: "T",
    message: "M",
  });
}

const past = () => new Date(Date.now() - 1000);

/** A minute pass at which everything that waits is due, the hourly status too. */
async function pass() {
  const prisma = getPrismaClient();
  await prisma.pushRelayRegistration.updateMany({
    data: { pausedUntil: null, statusCheckedAt: null },
  });
  await prisma.pushRelayRegistration.updateMany({
    where: { nextProbeAt: { not: null } },
    data: { nextProbeAt: past() },
  });
  await prisma.pushRelayDelivery.updateMany({
    where: { status: "pending" },
    data: { nextAttemptAt: past() },
  });
  const { runRelayMaintenance } = await import("@/lib/push-relay/maintenance");
  await runRelayMaintenance();
}

const statuses = async () =>
  (await getPrismaClient().pushRelayDelivery.findMany()).map((d) => d.status);

const channelOn = async (userId: string) =>
  (
    await getPrismaClient().notificationChannel.findFirstOrThrow({
      where: { userId, type: "APNS" },
    })
  ).enabled;

/** What the relay does to a push, and how often it arrives once that ends. */
const ANSWERS: Array<[string, () => void, number]> = [
  ["no connection", () => void (fake.down = true), 1],
  ["a timeout", timeOut, 1],
  ["an unsigned answer", unsigned, 1],
  ["401 bad_signature", () => refuse(401, "bad_signature"), 1],
  ["401 unknown_instance", () => refuse(401, "unknown_instance"), 0],
  ["403 instance_suspended", () => refuse(403, "instance_suspended"), 1],
  ["403 instance_revoked", () => refuse(403, "instance_revoked"), 0],
  ["426 min_server_version", () => refuse(426, "min_server_version"), 1],
  ["429 instance_rate", () => refuse(429, "instance_rate", 30), 1],
  ["500 internal", () => refuse(500, "internal"), 1],
  ["503 overloaded", () => refuse(503, "overloaded", 2), 1],
  ["503 without a hint", () => void (fake.unavailable = true), 1],
];

function refuse(status: number, error: string, retryAfter?: number) {
  fake.refuse.set("/v1/push", { status, error });
  fake.retryAfter = retryAfter ?? null;
}

function unsigned() {
  refuse(500, "internal");
  fake.forge = true;
}

function timeOut() {
  relay.current = {
    handle: async () => {
      throw Object.assign(new Error("aborted"), { kind: "timeout" });
    },
  };
}

function recover() {
  relay.current = fake;
  fake.down = false;
  fake.forge = false;
  fake.unavailable = false;
  fake.retryAfter = null;
  fake.refuse.clear();
}

describe("a push the relay did not take", () => {
  it.each(ANSWERS)("%s", async (_name, trouble, arrives) => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "e1".repeat(32));
    trouble();

    expect((await alert(session.userId)).dispatched).toBe(false);
    for (let i = 0; i < 3; i++) await pass();
    expect(await statuses()).toHaveLength(1);
    expect(fake.apns).toHaveLength(0);

    recover();
    for (let i = 0; i < 4; i++) await pass();
    expect(fake.apns).toHaveLength(arrives);

    // What the relay never took back ends at the alert's deadline.
    await getPrismaClient().pushRelayDelivery.updateMany({
      where: { status: "pending" },
      data: { expiresAt: past() },
    });
    await pass();
    expect(fake.apns).toHaveLength(arrives);
    expect(await statuses()).not.toContain("pending");
    expect(await channelOn(session.userId)).toBe(true);
  });

  it("ends every alert at its deadline while the relay stays away", async () => {
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "e2".repeat(32));
    fake.down = true;
    for (let i = 0; i < 5; i++) await alert(session.userId);
    expect(await statuses()).toHaveLength(5);
    await getPrismaClient().pushRelayDelivery.updateMany({
      data: { expiresAt: past() },
    });
    await pass();
    expect(new Set(await statuses())).toEqual(new Set(["dropped"]));
    recover();
    await pass();
    await pass();
    expect(fake.apns).toHaveLength(0);
  });
});

describe("a pause that outlasts a silent push", () => {
  it("queues one sync and one wake however often the minute job runs", async () => {
    const prisma = getPrismaClient();
    const { instanceId } = await enableRelay();
    const { deviceId } = await bindDevice(instanceId, "e4".repeat(32));
    await prisma.pushRelayDelivery.deleteMany({});
    await prisma.pushWake.deleteMany({});
    await prisma.pushRelayRegistration.updateMany({
      data: { pausedUntil: new Date(Date.now() + 2 * 3600_000) },
    });
    const now = new Date();
    const { oweIntakeSync, owePendingDomains } =
      await import("@/lib/push-relay/owed-silent");
    await oweIntakeSync([deviceId], now);
    await owePendingDomains(deviceId, ["measurements"], now);

    const { flushDueDataChanges } =
      await import("@/lib/push-relay/data-changed");
    const { runRelayMaintenance } =
      await import("@/lib/push-relay/maintenance");
    // Two hours of passes in steps the wake's own window lets through.
    for (let minute = 0; minute < 120; minute += 10) {
      const at = new Date(now.getTime() + minute * 60_000);
      await flushDueDataChanges(at);
      await runRelayMaintenance(at);
    }

    const rows = await prisma.pushRelayDelivery.findMany({
      orderBy: { eventType: "asc" },
      select: { eventType: true, status: true, reason: true },
    });
    expect(rows).toEqual([
      { eventType: "DATA_CHANGED", status: "pending", reason: "relay_paused" },
      {
        eventType: "MEDICATION_INTAKE_SYNC",
        status: "pending",
        reason: "relay_paused",
      },
    ]);
    expect(fake.apns).toHaveLength(0);
  });
});

describe("a server that ran an older version until now", () => {
  it("keeps registration and device, and sends what was waiting once", async () => {
    const prisma = getPrismaClient();
    const { instanceId } = await enableRelay();
    const { session } = await bindDevice(instanceId, "e3".repeat(32));
    fake.down = true;
    await alert(session.userId);
    // As the version before wrote it: no mark of the keys, no ledger entry.
    const row = await prisma.pushRelayDelivery.findFirstOrThrow();
    const item = { ...(row.item as Record<string, string>) };
    delete item.sealedFor;
    delete item.ledger;
    await prisma.pushRelayDelivery.update({
      where: { id: row.id },
      data: { item },
    });
    recover();
    await pass();
    await pass();
    expect(fake.apns).toHaveLength(1);
    expect(await statuses()).toEqual(["accepted"]);
    expect(await prisma.pushRelayRegistration.findFirstOrThrow()).toMatchObject(
      { instanceId, state: "ok" },
    );
    expect(
      await prisma.device.findFirstOrThrow({
        where: { userId: session.userId },
      }),
    ).toMatchObject({ relayState: "bound" });
  });
});
