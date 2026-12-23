/**
 * Switching the relay off holds, whatever the relay answers.
 *
 * The switch-off waits as `deleting` until the relay confirmed it. The
 * answer to that request used to write the registration's state like any
 * other answer, so a relay that said the instance is suspended or this
 * server too old brought the offer back, and the apps bound themselves
 * again. `deleting` is final now: only the operator's own switch-on leaves
 * it.
 *
 * Every request-level answer of the relay (`spec/protocol.md`, "Per
 * request") is run through the switch-off here. Gone: the relay deleted the
 * instance, does not know it, revoked it (its bindings went with that), or
 * refuses every key this server has. Anything else is asked again.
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
import { callRoute } from "../kit/call-route";
import type { SessionFixture } from "../kit/factories";
import { bindDevice, enableRelay } from "./push-relay-kit";
import { generateEd25519 } from "@/lib/push-relay/statements";

let fake: FakeRelay;
const DAY = 24 * 3600_000;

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

interface Status {
  offered: boolean;
  operatorDecision: string;
  instanceId: string | null;
  state: string;
}

async function switchRelay(auth: SessionFixture, enabled: boolean) {
  const { PUT } = await import("@/app/api/admin/push-relay/route");
  const res = await callRoute<Status>(PUT, {
    method: "PUT",
    route: "/api/admin/push-relay",
    auth,
    body: enabled
      ? { enabled: true, acceptTerms: true, householdOnly: true }
      : { enabled: false },
  });
  expect(res.status).toBe(200);
  return res.data;
}

async function status(auth: SessionFixture) {
  const { GET } = await import("@/app/api/admin/push-relay/route");
  const res = await callRoute<Status>(GET, {
    method: "GET",
    route: "/api/admin/push-relay",
    auth,
  });
  return res.data;
}

async function maintenance() {
  const { runRelayMaintenance } = await import("@/lib/push-relay/maintenance");
  return runRelayMaintenance();
}

const registrations = () => getPrismaClient().pushRelayRegistration.findMany();

describe("the answer to a switch-off", () => {
  it.each([
    [401, "unknown_instance", "gone"],
    [401, "bad_signature", "gone"],
    [403, "instance_revoked", "gone"],
    [400, "nonce_required", "waits"],
    [401, "stale_timestamp", "waits"],
    [401, "replayed", "waits"],
    [403, "instance_suspended", "waits"],
    [404, "not_found", "waits"],
    [411, "length_required", "waits"],
    [422, "invalid_item", "waits"],
    [426, "min_server_version", "waits"],
    [429, "instance_rate", "waits"],
    [503, "overloaded", "waits"],
    [503, "storage_unavailable", "waits"],
    [500, "internal", "waits"],
  ] as const)("%i %s: %s, and the no stands", async (code, error, then) => {
    const { adminSession } = await enableRelay();
    fake.refuse.set("/v1/instances/self", { status: code, error });
    const after = await switchRelay(adminSession, false);
    expect(after).toMatchObject({ offered: false, operatorDecision: "off" });
    const left = await registrations();
    if (then === "gone") {
      expect(left).toEqual([]);
      return;
    }
    expect(left).toEqual([expect.objectContaining({ state: "deleting" })]);
    // The next pass asks again and ends it once the relay agrees.
    await maintenance();
    expect(await status(adminSession)).toMatchObject({
      offered: false,
      operatorDecision: "off",
    });
    fake.refuse.clear();
    await maintenance();
    expect(await registrations()).toEqual([]);
    expect(fake.instances.size).toBe(0);
  });

  it.each([
    [403, "instance_suspended"],
    [426, "min_server_version"],
  ] as const)(
    "gives up after seven days of %i %s, not before",
    async (code, error) => {
      const { adminSession } = await enableRelay();
      fake.refuse.set("/v1/instances/self", { status: code, error });
      await switchRelay(adminSession, false);
      const prisma = getPrismaClient();
      const since = (days: number) =>
        prisma.pushRelayRegistration.updateMany({
          data: { stateSince: new Date(Date.now() - days * DAY) },
        });
      await since(6.9);
      await maintenance();
      expect(await registrations()).toHaveLength(1);
      await since(7.1);
      await maintenance();
      expect(await registrations()).toEqual([]);
    },
  );

  it("does not give up on a relay that is only out of reach", async () => {
    const { adminSession } = await enableRelay();
    fake.down = true;
    await switchRelay(adminSession, false);
    await getPrismaClient().pushRelayRegistration.updateMany({
      data: { stateSince: new Date(Date.now() - 30 * DAY) },
    });
    await maintenance();
    expect(await registrations()).toHaveLength(1);
  });

  it("is not undone by a push answer still on its way", async () => {
    const { instanceId, adminSession } = await enableRelay();
    const { session } = await bindDevice(instanceId, "a1".repeat(32));
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let arrived = false;
    relay.current = {
      handle: async (url, init) => {
        const { pathname } = new URL(url.toString());
        // The push reached the relay before the switch-off; its answer is
        // held back. The switch-off itself finds the relay out of reach.
        if (pathname === "/v1/push") {
          const answer = await fake.handle(url, init);
          arrived = true;
          await gate;
          return answer;
        }
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          kind: "network",
        });
      },
    };
    const { dispatchNotification } =
      await import("@/lib/notifications/dispatcher");
    const sending = dispatchNotification({
      userId: session.userId,
      eventType: "MEDICATION_LOW_STOCK",
      title: "T",
      message: "M",
    });
    await eventually(() => arrived);
    await switchRelay(adminSession, false);
    release();
    await sending;
    // The relay took the push; its outbox row went with the switch-off, and
    // that is no failure of the iPhone channel.
    expect(
      await getPrismaClient().notificationChannel.findFirstOrThrow({
        where: { userId: session.userId, type: "APNS" },
        select: { consecutiveFailures: true, lastFailureReason: true },
      }),
    ).toEqual({ consecutiveFailures: 0, lastFailureReason: null });
    expect(await registrations()).toEqual([
      expect.objectContaining({ state: "deleting" }),
    ]);
    expect(await status(adminSession)).toMatchObject({
      offered: false,
      operatorDecision: "off",
    });
  });
});

describe("off and on again after the relay stopped accepting the key", () => {
  it("registers anew under a fresh key", async () => {
    const { instanceId, adminSession } = await enableRelay();
    // A database restored from before the last key rotation: the relay
    // knows a key this server does not have.
    fake.instances.set(instanceId, generateEd25519().publicKey);
    await switchRelay(adminSession, false);
    expect(await registrations()).toEqual([]);
    const on = await switchRelay(adminSession, true);
    expect(on).toMatchObject({ offered: true, state: "ok" });
    expect(on.instanceId).not.toBe(instanceId);
  });

  it("does so as well when the switch-off never reached the relay", async () => {
    const { instanceId, adminSession } = await enableRelay();
    fake.instances.set(instanceId, generateEd25519().publicKey);
    fake.down = true;
    await switchRelay(adminSession, false);
    expect(await registrations()).toHaveLength(1);
    fake.down = false;
    const on = await switchRelay(adminSession, true);
    expect(on).toMatchObject({
      offered: true,
      state: "ok",
      operatorDecision: "on",
    });
    expect(on.instanceId).not.toBe(instanceId);
  });

  it("keeps the instance when the relay still accepts the key", async () => {
    const { instanceId, adminSession } = await enableRelay();
    fake.down = true;
    await switchRelay(adminSession, false);
    fake.down = false;
    const on = await switchRelay(adminSession, true);
    expect(on).toMatchObject({ offered: true, state: "ok", instanceId });
  });
});
