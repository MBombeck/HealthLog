/**
 * A server with its own APNs key and a relay registration starts its Live
 * Activities over the relay.
 *
 * Such a server sends a bound device's alerts and syncs over its own key
 * (`routeFor` reads `direct`), and the Live Activity pass used to ask for the
 * `relay` route, so no Activity ever started there. The pass reads the
 * relay's own reach now: exactly one start over the relay, with or without
 * the key, none while the operator's switch is off, and none over the key.
 *
 * The relay holds a new binding as `provisional` and refuses every Live
 * Activity push of it until Apple accepted one push (`spec/protocol.md`,
 * push check 4). The activating push asked for the `relay` route as well,
 * so on such a server a new binding never turned active and every start was
 * refused. It goes over the relay now, and the pass sends no Activity push
 * to a binding not proven active (`binding_provisional`), nor a start to a
 * device nobody has used for two weeks (`device_idle`).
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
import { makeMedication } from "../kit/factories";
import { bindDevice, enableRelay, registerDevice } from "./push-relay-kit";
import { tokenTagHex } from "@/lib/push-relay/encoding";
import {
  activityText,
  bindText,
  laConsentText,
  laStartText,
  signText,
} from "@/lib/push-relay/statements";
import { runLiveActivityRelayPass } from "@/lib/push-relay/live-activity";
import { RELAY_CONSENT_TEXT_VERSION } from "@/lib/push-relay/config";
import { WideEventBuilder } from "@/lib/logging/event-builder";

const TOKEN = "a1".repeat(32);
const LA_TOKEN = "7c".repeat(32);
const START_TOKEN = "5a".repeat(32);
const APNS_ENV_KEYS = [
  "APNS_KEY_ID",
  "APNS_TEAM_ID",
  "APNS_BUNDLE_ID",
  "APNS_KEY",
  "APNS_KEY_FILE",
  "APNS_PRODUCTION",
] as const;
const now = () => Math.floor(Date.now() / 1000);

let fake: FakeRelay;

async function resetApns(): Promise<void> {
  const apns = await import("@/lib/notifications/senders/apns");
  apns.resetApnsForTesting();
}

async function withoutOwnApnsKey(): Promise<void> {
  for (const k of APNS_ENV_KEYS) vi.stubEnv(k, "");
  await resetApns();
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
  await resetApns();
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("PUSH_RELAY_URL", RELAY_URL);
  vi.stubEnv("PUSH_RELAY_KEYS", RELAY_PUBLIC_KEY);
  vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
  await withoutOwnApnsKey();
  await truncateAllTables(getPrismaClient());
  fake = new FakeRelay();
  relay.current = fake;
  apnsSendMock.mockImplementation(async (_note: unknown, token: string) => ({
    sent: [{ device: token }],
    failed: [],
  }));
});

/** A time zone in which the real clock reads about noon. */
function noonZone(): string {
  const offset = 12 - new Date().getUTCHours();
  if (offset === 0) return "UTC";
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

function hhmm(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/**
 * A relay-bound device with its Live Activity consent and push-to-start
 * token, and a daily dose of an opted-in medication half an hour ahead.
 */
async function boundDeviceWithDueDose() {
  const { instanceId } = await enableRelay();
  const bound = await bindDevice(instanceId, TOKEN);
  const seed = bound.binding.seed;
  const base = {
    host: RELAY_HOST,
    instanceId,
    tokenTag: tokenTagHex(TOKEN) as string,
  };
  const iat = now();
  const startStatement = {
    instanceId,
    tokenTag: base.tokenTag,
    laTokenTag: tokenTagHex(START_TOKEN) as string,
    iat,
  };
  const registered = await registerDevice(bound.session, {
    token: `device-${TOKEN.slice(0, 6)}`,
    bundleId: "dev.healthlog.app",
    apnsToken: TOKEN,
    apnsEnvironment: "production",
    liveActivityConsent: {
      textVersion: "2026-11-21",
      iat,
      signature: signText(
        seed,
        laConsentText({ ...base, textVersion: "2026-11-21", iat }),
      ).toString("base64url"),
    },
    liveActivityStart: {
      token: START_TOKEN,
      statement: startStatement,
      signature: signText(
        seed,
        laStartText({ ...base, startTokenTag: startStatement.laTokenTag, iat }),
      ).toString("base64url"),
    },
  });
  expect(registered.status).toBe(201);
  expect(registered.data.push.liveActivityConsent).toBe(true);

  const userId = bound.session.userId;
  const tz = noonZone();
  await getPrismaClient().user.update({
    where: { id: userId },
    data: { timezone: tz },
  });
  const slot = new Date(Date.now() + 30 * 60_000);
  slot.setUTCSeconds(0, 0);
  const time = hhmm(slot, tz);
  const medication = await makeMedication(
    { id: userId },
    {
      createdAt: new Date(slot.getTime() - 2 * 24 * 3600_000),
      liveActivityEnabled: true,
    },
    [{ windowStart: time, windowEnd: time, timesOfDay: [time] }],
  );
  await getPrismaClient().medicationIntakeEvent.create({
    data: { userId, medicationId: medication.id, scheduledFor: slot },
  });
  fake.apns.length = 0;
  apnsSendMock.mockClear();
  return {
    seed,
    base,
    session: bound.session,
    medication,
    slot,
    bindingKey: bound.binding.publicKey.toString("base64url"),
  };
}

const relayStarts = () =>
  fake.apns.filter(
    (a) =>
      a.pushClass === "liveactivity" &&
      (a.payload.aps as Record<string, unknown>).event === "start",
  );

/** Live Activity pushes sent with this server's own key. */
const ownKeyActivityPushes = () =>
  apnsSendMock.mock.calls.filter(([note]) =>
    String((note as { topic?: string }).topic ?? "").endsWith(
      ".push-type.liveactivity",
    ),
  );

describe("a Live Activity start", () => {
  it("goes over the relay once on a server with its own APNs key", async () => {
    await withOwnApnsKey();
    await boundDeviceWithDueDose();
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 0 });
    expect(relayStarts()).toHaveLength(1);
    expect(relayStarts()[0]!.token).toBe(START_TOKEN);
    expect(ownKeyActivityPushes()).toHaveLength(0);
  });

  it("goes over the relay once on a server without one", async () => {
    await boundDeviceWithDueDose();
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 0 });
    expect(relayStarts()).toHaveLength(1);
    expect(ownKeyActivityPushes()).toHaveLength(0);
  });

  it("goes nowhere while the operator's switch is off", async () => {
    await withOwnApnsKey();
    await boundDeviceWithDueDose();
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "");
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 0 });
    expect(relayStarts()).toHaveLength(0);
    expect(ownKeyActivityPushes()).toHaveLength(0);
  });
});

const relayItems = (cls: string) => fake.wire.filter((i) => i.class === cls);

describe("a freshly bound device on a server with its own APNs key", () => {
  it("gets its activating push over the relay, then its first start", async () => {
    await withOwnApnsKey();
    fake.bindState = "provisional";
    await boundDeviceWithDueDose();
    // The registration answered before its activating push went out.
    await vi.waitFor(() =>
      expect(fake.bindings.get(TOKEN)?.state).toBe("active"),
    );
    expect(relayItems("silent")).toHaveLength(1);
    const pass = await runLiveActivityRelayPass();
    expect(pass).toMatchObject({ started: 1 });
    expect(pass.blocked).toEqual({});
    expect(relayStarts()).toHaveLength(1);
    expect(ownKeyActivityPushes()).toHaveLength(0);
    const start = await getPrismaClient().pushRelayDelivery.findFirst({
      where: { eventType: "LIVE_ACTIVITY_START" },
      select: { status: true },
    });
    expect(start?.status).toBe("accepted");
  });

  it("gets no start while its binding is provisional", async () => {
    await withOwnApnsKey();
    fake.bindState = "provisional";
    // The relay holds the device's silent pushes: the activation is owed.
    fake.itemAnswer = (item) =>
      item.class === "silent"
        ? {
            status: 429,
            error: "device_quota",
            scope: "device",
            retryAfter: 3600,
          }
        : null;
    await boundDeviceWithDueDose();
    await vi.waitFor(() => expect(relayItems("silent")).toHaveLength(1));
    const pass = await runLiveActivityRelayPass();
    expect(pass).toMatchObject({
      started: 0,
      blocked: { binding_provisional: 1 },
    });
    // No push the relay would refuse, and no second activation inside the
    // retry window.
    expect(relayItems("liveactivity")).toHaveLength(0);
    expect(relayItems("silent")).toHaveLength(1);
    expect(fake.bindings.get(TOKEN)?.state).toBe("provisional");
  });

  it("activates a binding the relay answered as active, then starts", async () => {
    await withOwnApnsKey();
    await boundDeviceWithDueDose();
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    expect(relayItems("silent")).toHaveLength(1);
    expect(relayStarts()).toHaveLength(1);
  });
});

describe("a device nobody has used for two weeks", () => {
  it("gets no start and no activating push", async () => {
    await withOwnApnsKey();
    await boundDeviceWithDueDose();
    await getPrismaClient().device.updateMany({
      data: { lastSeen: new Date(Date.now() - 15 * 24 * 3600_000) },
    });
    const pass = await runLiveActivityRelayPass();
    expect(pass).toMatchObject({ started: 0, blocked: { device_idle: 1 } });
    expect(relayStarts()).toHaveLength(0);
    expect(relayItems("silent")).toHaveLength(0);
  });

  it("gets no start once its binding is active either", async () => {
    await withOwnApnsKey();
    await boundDeviceWithDueDose();
    // An earlier pass proved the binding while the phone was in use.
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    await getPrismaClient().pushRelayDelivery.deleteMany({
      where: { eventType: "LIVE_ACTIVITY_START" },
    });
    await getPrismaClient().device.updateMany({
      data: { lastSeen: new Date(Date.now() - 15 * 24 * 3600_000) },
    });
    fake.wire.length = 0;
    const pass = await runLiveActivityRelayPass();
    expect(pass).toMatchObject({ started: 0, blocked: { device_idle: 1 } });
    expect(relayItems("liveactivity")).toHaveLength(0);
  });
});

describe("the end of an answered dose on a server with its own APNs key", () => {
  it("goes over the relay for an Activity the relay started", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    const iat = now();
    const laTokenTag = tokenTagHex(LA_TOKEN) as string;
    const statement = { ...t.base, laTokenTag, iat };
    delete (statement as { host?: string }).host;
    const registered = await registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
      liveActivityTokens: [
        {
          token: LA_TOKEN,
          statement,
          signature: signText(
            t.seed,
            activityText({ ...t.base, laTokenTag, iat }),
          ).toString("base64url"),
          relayStart: true,
          medicationId: t.medication.id,
          slotInstant: t.slot.toISOString(),
        },
      ],
    });
    expect(registered.status).toBeLessThan(300);
    await getPrismaClient().medicationIntakeEvent.updateMany({
      where: { medicationId: t.medication.id },
      data: { takenAt: new Date() },
    });
    fake.apns.length = 0;
    apnsSendMock.mockClear();

    const { ACTIVITY_DEVICE_SELECT, endAnsweredActivities, memoEndState } =
      await import("@/lib/notifications/live-activity-answered");
    const { loadPushContext } = await import("@/lib/push-relay/route-device");
    const device = await getPrismaClient().device.findFirstOrThrow({
      where: { apnsToken: TOKEN },
      select: ACTIVITY_DEVICE_SELECT,
    });
    const ended = await endAnsweredActivities(
      device,
      { ctx: await loadPushContext(), bundleId: "dev.healthlog.app" },
      memoEndState(t.session.userId),
    );
    expect(ended.activityIds).toHaveLength(1);
    expect(
      fake.apns.filter(
        (a) =>
          a.pushClass === "liveactivity" &&
          (a.payload.aps as Record<string, unknown>).event === "end",
      ),
    ).toHaveLength(1);
    // This server's key would send the app's content state, which the
    // relay's attributes type does not read.
    expect(ownKeyActivityPushes()).toHaveLength(0);
  });
});

describe("an activation on a server with its own APNs key and a full silent window", () => {
  /** Silent pushes sent with this server's own key. */
  const ownKeySilent = () =>
    apnsSendMock.mock.calls.filter(
      ([note]) =>
        (note as { pushType?: string }).pushType === "background" ||
        JSON.stringify((note as { payload?: unknown }).payload ?? {}).includes(
          "content-available",
        ),
    );

  it("goes over the relay, is never owed, and the first start follows", async () => {
    await withOwnApnsKey();
    fake.bindState = "provisional";
    // The activation at the bind fails for good, so the pass has to send it.
    fake.itemAnswer = (item) =>
      item.class === "silent" ? { status: 422, error: "invalid_item" } : null;
    await boundDeviceWithDueDose();
    await vi.waitFor(() => expect(relayItems("silent")).toHaveLength(1));
    fake.itemAnswer = null;
    const prisma = getPrismaClient();
    const device = await prisma.device.findFirstOrThrow({
      where: { apnsToken: TOKEN },
      select: { id: true },
    });
    await prisma.pushRelayDelivery.deleteMany({});
    // Six silent pushes over this server's own key within the hour: the
    // relay never saw them.
    const now = Date.now();
    await prisma.pushWake.createMany({
      data: [0, 1, 2, 3, 4, 5].map((i) => ({
        deviceId: device.id,
        kind: i < 3 ? "DATA_CHANGED" : "MEDICATION_INTAKE_SYNC",
        createdAt: new Date(now - (i + 1) * 60_000),
      })),
    });
    apnsSendMock.mockClear();

    const { flushOwedIntakeSyncs } =
      await import("@/lib/push-relay/medication-pushes");
    const pass = await runLiveActivityRelayPass();
    await flushOwedIntakeSyncs();
    await flushOwedIntakeSyncs();

    expect(relayItems("silent")).toHaveLength(2);
    expect(fake.bindings.get(TOKEN)?.state).toBe("active");
    expect(pass).toMatchObject({ started: 1, blocked: {} });
    expect(relayStarts()).toHaveLength(1);
    // Nothing is owed and nothing goes over this server's own key.
    const owed = await prisma.pushDataChange.findFirst({
      where: { deviceId: device.id, intakeSyncOwedAt: { not: null } },
    });
    expect(owed).toBeNull();
    expect(ownKeySilent()).toHaveLength(0);
  });
});

describe("an activation the relay's silent budget holds back beside this server's key", () => {
  it("is logged as held, not owed, and leaves no debt", async () => {
    await withOwnApnsKey();
    const { session } = await boundDeviceWithDueDose();
    const prisma = getPrismaClient();
    const device = await prisma.device.findFirstOrThrow({
      where: { apnsToken: TOKEN },
      select: { id: true },
    });
    // Six silent pushes over the relay within the hour: its budget is spent.
    const at = Date.now();
    await prisma.pushRelayDelivery.createMany({
      data: [0, 1, 2, 3, 4, 5].map((i) => ({
        deviceId: device.id,
        ref: `held-${i}`,
        pushClass: "silent",
        eventType: "MEDICATION_INTAKE_SYNC",
        status: "accepted",
        expiresAt: new Date(at + 3600_000),
        createdAt: new Date(at - (i + 1) * 60_000),
      })),
    });
    const addMeta = vi.spyOn(WideEventBuilder.prototype, "addMeta");
    try {
      const { activateRelayBinding } =
        await import("@/lib/push-relay/medication-pushes");
      await activateRelayBinding(session.userId, device.id);
      const logged = addMeta.mock.calls
        .filter(([key]) => key === "relay_binding_activation")
        .map(([, value]) => value);
      expect(logged).toEqual(["held"]);
    } finally {
      addMeta.mockRestore();
    }
    const owed = await prisma.pushDataChange.findFirst({
      where: { deviceId: device.id, intakeSyncOwedAt: { not: null } },
    });
    expect(owed).toBeNull();
  });
});

describe("the Live Activity consent after the relay dropped the binding", () => {
  type Bound = Awaited<ReturnType<typeof boundDeviceWithDueDose>>;

  /** The app binds the same key again, with a higher `seq`. */
  async function rebind(t: Bound, extra: Record<string, unknown> = {}) {
    const statement = {
      instanceId: t.base.instanceId,
      tokenTag: t.base.tokenTag,
      kind: "device" as const,
      seq: 2,
      iat: now(),
    };
    return registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
      relayConsent: { granted: true, textVersion: RELAY_CONSENT_TEXT_VERSION },
      relayBinding: {
        bindingKey: t.bindingKey,
        statement,
        signature: signText(
          t.seed,
          bindText({ host: RELAY_HOST, ...statement }),
        ).toString("base64url"),
      },
      ...extra,
    });
  }

  function consent(t: Bound) {
    const iat = now();
    return {
      textVersion: "2026-11-21",
      iat,
      signature: signText(
        t.seed,
        laConsentText({ ...t.base, textVersion: "2026-11-21", iat }),
      ).toString("base64url"),
    };
  }

  it("is not counted after a rebind until the device signs it again", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    // The relay removed the binding, and its consent with it.
    fake.bindings.delete(TOKEN);
    const rebound = await rebind(t);
    expect(rebound.status).toBeLessThan(300);
    expect(rebound.data.push.relayState).toBe("bound");
    expect(rebound.data.push.liveActivityConsent).toBe(false);

    const pass = await runLiveActivityRelayPass();
    expect(pass).toMatchObject({
      started: 0,
      blocked: { relay_consent_missing: 1 },
    });
    expect(relayItems("liveactivity")).toHaveLength(0);

    const signed = await registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
      liveActivityConsent: consent(t),
    });
    expect(signed.data.push.liveActivityConsent).toBe(true);
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
    expect(relayStarts()).toHaveLength(1);
  });

  it("stays counted after a rebind with the same key the relay kept", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    const before = await getPrismaClient().device.findFirstOrThrow({
      where: { apnsToken: TOKEN },
      select: { relayBoundAt: true },
    });
    // The relay still holds the binding and its consent: it answers 200.
    const rebound = await rebind(t);
    expect(rebound.status).toBeLessThan(300);
    expect(rebound.data.push.relayState).toBe("bound");
    expect(rebound.data.push.liveActivityConsent).toBe(true);
    const after = await getPrismaClient().device.findFirstOrThrow({
      where: { apnsToken: TOKEN },
      select: { relayBoundAt: true },
    });
    expect(after.relayBoundAt).toEqual(before.relayBoundAt);
    expect(await runLiveActivityRelayPass()).toMatchObject({
      started: 1,
      blocked: {},
    });
  });

  it("asks for a new binding when the relay no longer knows it at the consent", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    // The relay lost the binding; the server has not heard of it yet.
    fake.bindings.delete(TOKEN);
    const signed = await registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
      liveActivityConsent: consent(t),
    });
    expect(signed.data.push.relayState).toBe("rebind_needed");
    expect(signed.data.push.liveActivityConsent).toBe(false);
  });

  it("is counted again when the rebind carries a fresh one", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    fake.bindings.delete(TOKEN);
    const rebound = await rebind(t, { liveActivityConsent: consent(t) });
    expect(rebound.data.push.liveActivityConsent).toBe(true);
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
  });

  it("is not counted once the relay refused a start for it", async () => {
    await withOwnApnsKey();
    const t = await boundDeviceWithDueDose();
    // Bound and consented a while ago; the relay lost the consent since,
    // without this server hearing of it.
    await getPrismaClient().device.updateMany({
      data: {
        relayBoundAt: new Date(Date.now() - 3 * 3600_000),
        liveActivityConsentAt: new Date(Date.now() - 2 * 3600_000),
      },
    });
    fake.laConsents.delete(TOKEN);
    const first = await runLiveActivityRelayPass();
    expect(first).toMatchObject({ started: 0 });
    const refused = await getPrismaClient().pushRelayDelivery.findFirst({
      where: { eventType: "LIVE_ACTIVITY_START" },
      select: { status: true, reason: true },
    });
    expect(refused).toEqual({
      status: "failed",
      reason: "liveactivity_consent_required",
    });
    // A later dose, past the cool-down: still no start the relay would refuse.
    await getPrismaClient().pushRelayDelivery.updateMany({
      where: { eventType: "LIVE_ACTIVITY_START" },
      data: {
        createdAt: new Date(Date.now() - 31 * 60_000),
        medicationId: null,
        slotInstant: null,
      },
    });
    fake.wire.length = 0;
    const second = await runLiveActivityRelayPass();
    expect(second).toMatchObject({
      started: 0,
      blocked: { relay_consent_missing: 1 },
    });
    expect(relayItems("liveactivity")).toHaveLength(0);
    const me = await registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
    });
    expect(me.data.push.liveActivityConsent).toBe(false);

    const signed = await registerDevice(t.session, {
      token: `device-${TOKEN.slice(0, 6)}`,
      bundleId: "dev.healthlog.app",
      apnsToken: TOKEN,
      apnsEnvironment: "production",
      liveActivityConsent: consent(t),
    });
    expect(signed.data.push.liveActivityConsent).toBe(true);
    expect(await runLiveActivityRelayPass()).toMatchObject({ started: 1 });
  });
});
