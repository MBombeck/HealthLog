/**
 * The rebind nudge against Postgres (`push-relay/rebind-nudge.ts`): which
 * devices it wakes, once a day at most, and never once the device is bound
 * again. The push goes through the real APNs sender with `node-apn` faked,
 * so the wire shape is the one Apple would get.
 */
import { generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import {
  FakeRelay,
  RELAY_HOST,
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

const apnsSendMock = vi.hoisted(() => vi.fn());
vi.mock("@parse/node-apn", () => {
  class Provider {
    constructor(_opts: unknown) {
      void _opts;
    }
    send(...args: unknown[]) {
      return apnsSendMock(...args);
    }
    shutdown() {}
  }
  class Notification {
    public topic = "";
    public payload: unknown;
  }
  return { default: { Provider, Notification }, Provider, Notification };
});

import { getPrismaClient, truncateAllTables } from "./setup";
import { type SessionFixture } from "../kit/factories";
import {
  bindDevice,
  deviceBody,
  enableRelay,
  registerDevice,
} from "./push-relay-kit";
import { tokenTagHex } from "@/lib/push-relay/encoding";
import { NUDGE_KIND, runRelayRebindNudge } from "@/lib/push-relay/rebind-nudge";
import { bindText, signText } from "@/lib/push-relay/statements";
import { silentWindow } from "@/lib/push-relay/wakes";

const HOUR = 3600_000;

interface SentNote {
  pushType?: string;
  priority?: number;
  contentAvailable?: boolean;
  rawPayload?: Record<string, unknown>;
}

/** The APNs tokens the nudge went to, in send order. */
function nudged(): string[] {
  return apnsSendMock.mock.calls
    .filter(([note]) => (note as SentNote).rawPayload?.hl === "rebind")
    .map(([, token]) => token as string);
}

async function withOwnApnsKey(): Promise<void> {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  vi.stubEnv("APNS_KEY_ID", "ABCDE12345");
  vi.stubEnv("APNS_TEAM_ID", "TEAM123456");
  vi.stubEnv("APNS_BUNDLE_ID", "dev.healthlog.app");
  vi.stubEnv(
    "APNS_KEY",
    privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  vi.stubEnv("APNS_KEY_FILE", "");
  vi.stubEnv("APNS_PRODUCTION", "");
  (await import("@/lib/notifications/senders/apns")).resetApnsForTesting();
}

/**
 * A device bound through the fake relay, then put in `state` with its
 * binding gone, and with or without its Live Activity consent.
 */
async function deviceIn(
  token: string,
  opts: {
    state: "none" | "rebind_needed" | "bound";
    consent: boolean;
    session?: SessionFixture;
    lastSeen?: Date;
  },
) {
  const bound = await bindDevice(instanceId, token, opts.session);
  await getPrismaClient().device.update({
    where: { id: bound.deviceId },
    data: {
      liveActivityConsentAt: opts.consent ? new Date() : null,
      liveActivityConsentVersion: opts.consent ? "2026-11-21" : null,
      ...(opts.state === "bound"
        ? {}
        : { relayState: opts.state, relayBoundAt: null }),
      ...(opts.lastSeen ? { lastSeen: opts.lastSeen } : {}),
    },
  });
  return bound;
}

let instanceId: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("PUSH_RELAY_URL", RELAY_URL);
  vi.stubEnv("PUSH_RELAY_KEYS", RELAY_PUBLIC_KEY);
  vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
  await withOwnApnsKey();
  await truncateAllTables(getPrismaClient());
  relay.current = new FakeRelay();
  apnsSendMock.mockImplementation(async (_note: unknown, token: string) => ({
    sent: [{ device: token }],
    failed: [],
  }));
  ({ instanceId } = await enableRelay());
});

describe("the rebind nudge", () => {
  it("wakes only a recent device with its Live Activity consent whose binding is lost", async () => {
    await deviceIn("a1".repeat(32), { state: "none", consent: true });
    await deviceIn("b2".repeat(32), { state: "rebind_needed", consent: true });
    await deviceIn("c3".repeat(32), { state: "none", consent: false });
    await deviceIn("d4".repeat(32), { state: "rebind_needed", consent: false });
    await deviceIn("e5".repeat(32), {
      state: "rebind_needed",
      consent: true,
      lastSeen: new Date(Date.now() - 42 * 24 * HOUR),
    });
    await deviceIn("f6".repeat(32), { state: "bound", consent: true });
    apnsSendMock.mockClear();

    const facts = await runRelayRebindNudge();
    expect(facts).toEqual({ candidates: 2, sent: 2, failed: 0 });
    expect(nudged().sort()).toEqual(["a1".repeat(32), "b2".repeat(32)]);

    const [note] = apnsSendMock.mock.calls[0]! as [SentNote];
    expect(note.pushType).toBe("background");
    expect(note.priority).toBe(5);
    expect(note.contentAvailable).toBe(true);
    expect(note.rawPayload).toEqual({
      aps: { "content-available": 1 },
      hl: "rebind",
    });

    await vi.waitFor(async () => {
      const attempts = await getPrismaClient().pushAttempt.findMany({
        where: { eventType: NUDGE_KIND },
      });
      expect(attempts).toHaveLength(2);
      expect(attempts.every((a) => a.result === "ok")).toBe(true);
    });
  });

  it("sends at most one a day and stops once the device is bound", async () => {
    const token = "b2".repeat(32);
    const { session, binding } = await deviceIn(token, {
      state: "rebind_needed",
      consent: true,
    });
    apnsSendMock.mockClear();

    const t0 = new Date();
    await runRelayRebindNudge(t0);
    await runRelayRebindNudge(new Date(t0.getTime() + HOUR));
    await runRelayRebindNudge(new Date(t0.getTime() + 23 * HOUR));
    expect(nudged()).toEqual([token]);

    await runRelayRebindNudge(new Date(t0.getTime() + 25 * HOUR));
    expect(nudged()).toEqual([token, token]);

    // The app wakes and registers with a fresh statement by the key it
    // holds, as it answers `rebind_needed`.
    const statement = {
      instanceId,
      tokenTag: tokenTagHex(token) as string,
      kind: "device" as const,
      seq: 2,
      iat: Math.floor(Date.now() / 1000),
    };
    const { body } = deviceBody(instanceId, token);
    const res = await registerDevice(session, {
      ...body,
      relayBinding: {
        bindingKey: binding.publicKey.toString("base64url"),
        statement,
        signature: signText(
          binding.seed,
          bindText({ host: RELAY_HOST, ...statement }),
        ).toString("base64url"),
      },
    });
    expect(res.data.push.relayState).toBe("bound");
    apnsSendMock.mockClear();

    const facts = await runRelayRebindNudge(new Date(t0.getTime() + 50 * HOUR));
    expect(facts.candidates).toBe(0);
    expect(nudged()).toEqual([]);
  });

  it("spends none of the relay's silent budget", async () => {
    const { deviceId } = await deviceIn("a1".repeat(32), {
      state: "none",
      consent: true,
    });
    const now = new Date();
    expect((await runRelayRebindNudge(now)).sent).toBe(1);
    await getPrismaClient().pushWake.create({
      data: { deviceId, kind: "DATA_CHANGED", createdAt: now },
    });
    const window = await silentWindow(
      deviceId,
      new Date(now.getTime() + 60_000),
    );
    expect(window.map((r) => r.kind)).toEqual(["DATA_CHANGED"]);
  });

  it("leaves an account whose APNs channel is off alone", async () => {
    const { session } = await deviceIn("d4".repeat(32), {
      state: "rebind_needed",
      consent: true,
    });
    await getPrismaClient().notificationChannel.updateMany({
      where: { userId: session.userId, type: "APNS" },
      data: { enabled: false },
    });
    apnsSendMock.mockClear();

    expect((await runRelayRebindNudge()).candidates).toBe(0);
    expect(nudged()).toEqual([]);
  });
});
