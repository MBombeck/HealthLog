import { afterEach, describe, expect, it, vi } from "vitest";

import {
  attemptOutcome,
  diagnosticDevice,
  diagnosticPushAttempt,
  liveActivityStartState,
  maskApnsToken,
  relayDeliveryOutcome,
} from "@/lib/push-relay/diagnostics";
import {
  silentBudgetAllows,
  silentBudgetSummary,
  type SilentWindowRow,
} from "@/lib/push-relay/wakes";

const MIN = 60_000;
const T0 = new Date("2026-11-22T10:00:00.000Z");

function window(kinds: string[]): SilentWindowRow[] {
  return kinds.map((kind, i) => ({
    kind,
    createdAt: new Date(T0.getTime() + i * MIN),
  }));
}

describe("silent budget", () => {
  it("keeps the last two relay slots for the intake sync", () => {
    const four = window([
      "DATA_CHANGED",
      "MEDICATION_INTAKE_SYNC",
      "MEDICATION_INTAKE_SYNC",
      "HEALTHKIT_CATCH_UP",
    ]);
    expect(silentBudgetAllows(four, "relay", "HEALTHKIT_CATCH_UP")).toBe(false);
    expect(silentBudgetAllows(four, "relay", "MEDICATION_INTAKE_SYNC")).toBe(
      true,
    );
    // Over the server's own key only the wake limits apply.
    expect(silentBudgetAllows(four, "direct", "HEALTHKIT_CATCH_UP")).toBe(true);
  });

  it("caps wakes at four and DATA_CHANGED at three on any route", () => {
    const wakes = window([
      "DATA_CHANGED",
      "DATA_CHANGED",
      "DATA_CHANGED",
      "HEALTHKIT_CATCH_UP",
    ]);
    expect(silentBudgetAllows(wakes, "direct", "HEALTHKIT_CATCH_UP")).toBe(
      false,
    );
    const three = wakes.slice(0, 3);
    expect(silentBudgetAllows(three, "direct", "DATA_CHANGED")).toBe(false);
    expect(silentBudgetAllows(three, "direct", "HEALTHKIT_CATCH_UP")).toBe(
      true,
    );
  });

  it("summarises the numbers the send rule reads", () => {
    const rows = window([
      "DATA_CHANGED",
      "MEDICATION_INTAKE_SYNC",
      "HEALTHKIT_CATCH_UP",
    ]);
    expect(silentBudgetSummary(rows, "relay")).toEqual({
      windowMinutes: 60,
      limit: 6,
      wakeLimit: 4,
      usedInWindow: 3,
      wakesUsedInWindow: 2,
      nextFreeAt: null,
    });
    expect(silentBudgetSummary(rows, "direct").limit).toBeNull();
  });

  it("names when a spent relay budget frees up for the sync", () => {
    const six = window(Array(6).fill("MEDICATION_INTAKE_SYNC"));
    expect(silentBudgetSummary(six, "relay").nextFreeAt).toEqual(
      new Date(T0.getTime() + 60 * MIN),
    );
    // Seven in the window: two have to age out, the second one sets the time.
    const seven = window(Array(7).fill("MEDICATION_INTAKE_SYNC"));
    expect(silentBudgetSummary(seven, "relay").nextFreeAt).toEqual(
      new Date(T0.getTime() + 61 * MIN),
    );
    // A sync always fits over the server's own key.
    expect(silentBudgetSummary(seven, "direct").nextFreeAt).toBeNull();
  });

  it("agrees with the send rule on every window size", () => {
    for (let n = 0; n <= 8; n++) {
      const rows = window(Array(n).fill("MEDICATION_INTAKE_SYNC"));
      const free = silentBudgetSummary(rows, "relay").nextFreeAt === null;
      expect(free).toBe(
        silentBudgetAllows(rows, "relay", "MEDICATION_INTAKE_SYNC"),
      );
    }
  });
});

describe("diagnostic shapes", () => {
  it("masks an APNs token to eight characters each side", () => {
    const token = "a".repeat(8) + "0".repeat(48) + "b".repeat(8);
    expect(maskApnsToken(token)).toEqual({
      prefix: "aaaaaaaa",
      suffix: "bbbbbbbb",
    });
    expect(maskApnsToken("short")).toEqual({ prefix: null, suffix: null });
    expect(maskApnsToken(null)).toEqual({ prefix: null, suffix: null });
  });

  it("reads a relay outbox row as an outcome", () => {
    const at = new Date();
    expect(relayDeliveryOutcome({ status: "pending", confirmedAt: null })).toBe(
      "pending",
    );
    expect(
      relayDeliveryOutcome({ status: "accepted", confirmedAt: null }),
    ).toBe("accepted");
    expect(relayDeliveryOutcome({ status: "accepted", confirmedAt: at })).toBe(
      "opened",
    );
    expect(relayDeliveryOutcome({ status: "dropped", confirmedAt: null })).toBe(
      "dropped",
    );
    expect(relayDeliveryOutcome({ status: "failed", confirmedAt: null })).toBe(
      "failed",
    );
  });

  it("reads a delivery attempt as an outcome", () => {
    expect(attemptOutcome("ok")).toBe("accepted");
    expect(attemptOutcome("skipped")).toBe("skipped");
    expect(attemptOutcome("error")).toBe("failed");
  });

  it("maps an attempt and a device the way the admin diagnostic lists them", () => {
    const at = new Date("2026-11-22T09:00:00.000Z");
    expect(
      diagnosticPushAttempt({
        userId: "u1",
        recordUserId: null,
        recipientUserId: null,
        eventType: "MEDICATION_REMINDER",
        channel: "APNS",
        result: "ok",
        reason: null,
        createdAt: at,
      }),
    ).toEqual({
      recordUserId: "u1",
      recipientUserId: "u1",
      eventType: "MEDICATION_REMINDER",
      channel: "APNS",
      result: "ok",
      reason: null,
      at: at.toISOString(),
    });
    const device = diagnosticDevice(
      {
        id: "d1",
        platform: "ios",
        apnsToken: "",
        apnsEnvironment: null,
        lastSeen: at,
        relayState: "none",
        relayConflictAt: null,
        relayBoundAt: null,
        envelopeReportedAt: null,
        liveActivityConsentAt: null,
        laStartToken: null,
        laStartSignature: null,
        laStartStatement: null,
        pushKeyPublic: null,
        relayConsentAt: null,
        relayBindingKey: null,
        relayDeliveries: [],
      },
      {
        liveActivityWanted: true,
        push: null,
        now: at,
        provenActive: new Set(),
        consentHeld: new Set(),
      },
    );
    expect(device.hasApnsToken).toBe(false);
    // No relay context read: no relay start to judge.
    expect(device.liveActivityStart).toBeNull();
    expect(device.apnsTokenPrefix).toBeNull();
  });
});

describe("liveActivityStartState", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const now = new Date("2026-11-25T10:00:00Z");
  const iat = Math.floor(now.getTime() / 1000) - 3600;
  const ready = {
    id: "d1",
    platform: "ios",
    apnsToken: "ab".repeat(32),
    apnsEnvironment: "production",
    pushKeyPublic: "k".repeat(43),
    relayState: "bound",
    relayConsentAt: new Date("2026-11-01T10:00:00Z"),
    relayBindingKey: Buffer.alloc(32, 1).toString("base64url"),
    liveActivityConsentAt: new Date("2026-11-20T10:00:00Z"),
    laStartToken: "5a".repeat(32),
    laStartSignature: "sig",
    laStartStatement: { iat },
    lastSeen: new Date("2026-11-25T08:00:00Z"),
  };
  const push = {
    registration: { instanceId: "inst-1" },
    keys: {},
  } as unknown as Parameters<typeof liveActivityStartState>[1]["push"];
  const on = {
    wanted: true,
    push,
    now,
    provenActive: new Set(["d1"]),
    consentHeld: new Set(["d1"]),
  };

  it("is ready when nothing is in the way", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    expect(liveActivityStartState(ready, on)).toBe("ready");
  });

  it("does not arise without a medication that wants one, or off iOS", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    expect(liveActivityStartState(ready, { ...on, wanted: false })).toBeNull();
    expect(liveActivityStartState(ready, { ...on, push: null })).toBeNull();
    expect(
      liveActivityStartState({ ...ready, platform: "android" }, on),
    ).toBeNull();
  });

  it("names the switch, then the relay's reach, then the consent, then the token", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "");
    expect(
      liveActivityStartState(
        { ...ready, relayState: "none", liveActivityConsentAt: null },
        on,
      ),
    ).toBe("switch_off");
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    expect(
      liveActivityStartState(
        { ...ready, relayState: "none", liveActivityConsentAt: null },
        on,
      ),
    ).toBe("not_bound");
    expect(
      liveActivityStartState(
        { ...ready, liveActivityConsentAt: null, laStartToken: null },
        on,
      ),
    ).toBe("no_consent");
    expect(liveActivityStartState({ ...ready, laStartToken: null }, on)).toBe(
      "no_start_token",
    );
  });

  it("names an idle device, then a binding not proven active, as the pass does", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    const idle = { ...ready, lastSeen: new Date("2026-11-10T09:00:00Z") };
    expect(liveActivityStartState(idle, on)).toBe("device_idle");
    expect(
      liveActivityStartState(idle, { ...on, provenActive: new Set() }),
    ).toBe("device_idle");
    expect(
      liveActivityStartState(ready, { ...on, provenActive: new Set() }),
    ).toBe("binding_provisional");
    expect(
      liveActivityStartState(
        { ...ready, laStartToken: null },
        { ...on, provenActive: new Set() },
      ),
    ).toBe("binding_provisional");
    // What the operator or the person must fix first still comes first.
    expect(
      liveActivityStartState(
        { ...ready, liveActivityConsentAt: null },
        { ...on, provenActive: new Set() },
      ),
    ).toBe("no_consent");
  });

  it("names a consent the relay does not hold for the binding after a provisional one", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    const missing = { ...on, consentHeld: new Set<string>() };
    expect(liveActivityStartState(ready, missing)).toBe(
      "relay_consent_missing",
    );
    expect(
      liveActivityStartState(ready, { ...missing, provenActive: new Set() }),
    ).toBe("binding_provisional");
    // A device that never gave the consent says so, not that the relay lost it.
    expect(
      liveActivityStartState(
        { ...ready, liveActivityConsentAt: null },
        missing,
      ),
    ).toBe("no_consent");
  });

  it("counts a start statement the relay no longer takes as no token", () => {
    vi.stubEnv("PUSH_RELAY_LIVE_ACTIVITY", "on");
    expect(
      liveActivityStartState(
        { ...ready, laStartStatement: { iat: iat - 31 * 24 * 3600 } },
        on,
      ),
    ).toBe("no_start_token");
  });
});
