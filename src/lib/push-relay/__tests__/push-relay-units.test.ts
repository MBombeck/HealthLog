/**
 * The pure parts of the push relay client: plaintext and padding, the
 * breaker, sender-key publication and collapse ids, the binding check, and
 * which dispatcher alerts may travel over the relay.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { BUCKET } from "@/lib/push-relay/hpke";
import {
  buildPlaintext,
  newUlid,
  padPlaintext,
} from "@/lib/push-relay/plaintext";
import {
  afterSignedResponse,
  afterTransportFailure,
  isCircuitOpen,
  isTransportLikeStatus,
  probeDue,
} from "@/lib/push-relay/circuit";
import {
  collapseIdFor,
  publishedSenderKeys,
  senderKeyDue,
} from "@/lib/push-relay/sender-keys";
import {
  checkBindingStatement,
  stateAfterBind,
} from "@/lib/push-relay/binding";
import { alertMessage, relayCarries } from "@/lib/push-relay/apns-channel";
import { APP_ALERT_TEMPLATES } from "@/lib/push-relay/alert-templates";
import { relayConfig } from "@/lib/push-relay/config";
import { EVENT_TYPES, isSentEventType } from "@/lib/notifications/types";

const vectors = JSON.parse(
  readFileSync(
    path.join(__dirname, "fixtures", "relay-vectors-v1.json"),
    "utf8",
  ),
);
const keys = vectors.keys as Record<string, string>;

describe("plaintext", () => {
  it("makes a 26-character Crockford ULID that sorts by time", () => {
    const a = newUlid(1_795_000_000_000);
    const b = newUlid(1_795_000_001_000);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
  });

  it("clamps the lifetime to the class maximum", () => {
    const p = buildPlaintext({
      pushClass: "silent",
      type: "MEDICATION_INTAKE_SYNC",
      lifetimeSeconds: 99_999,
      nowMs: 1_795_000_000_000,
    });
    expect(p.exp - p.iat).toBe(3600);
  });

  it("shortens visible text to fit the bucket and pads with zeros", () => {
    const p = buildPlaintext({
      pushClass: "alert",
      type: "X",
      lifetimeSeconds: 60,
      text: { title: "ä".repeat(400), body: "ü".repeat(400) },
    });
    const { padded, plaintext } = padPlaintext("alert", p);
    expect(padded.length).toBe(BUCKET.alert);
    const len = padded.readUInt16BE(0);
    expect(len).toBeLessThanOrEqual(BUCKET.alert - 2);
    expect(padded.subarray(2 + len).every((b) => b === 0)).toBe(true);
    const decoded = JSON.parse(padded.subarray(2, 2 + len).toString("utf8"));
    expect(decoded).toEqual(plaintext);
    expect((plaintext.n?.title?.length ?? 0) < 400).toBe(true);
  });
});

describe("breaker", () => {
  const closed = {
    circuitFailures: 0,
    circuitOpenedAt: null,
    nextProbeAt: null,
  };
  const now = new Date("2026-12-01T08:00:00Z");

  it("opens on the third transport failure in a row, not before", () => {
    const one = afterTransportFailure(closed, now);
    const two = afterTransportFailure(one, now);
    expect(isCircuitOpen(two)).toBe(false);
    const three = afterTransportFailure(two, now);
    expect(isCircuitOpen(three)).toBe(true);
    expect(three.nextProbeAt!.getTime()).toBeGreaterThan(now.getTime());
    expect(probeDue(three, now)).toBe(false);
    expect(probeDue(three, new Date(now.getTime() + 2 * 60_000))).toBe(true);
    expect(isCircuitOpen(afterSignedResponse())).toBe(false);
  });

  it("slows the probe after fifteen minutes", () => {
    const open = { circuitFailures: 3, circuitOpenedAt: now, nextProbeAt: now };
    const later = new Date(now.getTime() + 16 * 60_000);
    const next = afterTransportFailure(open, later);
    expect(next.nextProbeAt!.getTime()).toBeGreaterThan(
      later.getTime() + 60_000,
    );
  });

  /**
   * The minutes between two probes of one server. Only the minute pass
   * probes, so a probe goes with the first pass at which it is due; the relay
   * answers (or times out) `latency` after the pass began.
   */
  function probeSteps(outageMinutes: number, latency: number): number[] {
    const start = now.getTime();
    let state = afterTransportFailure(
      { ...closed, circuitFailures: 2 },
      new Date(start + latency),
    );
    const steps: number[] = [];
    let last = 0;
    for (let minute = 1; ; minute += 1) {
      const pass = start + minute * 60_000;
      if (!probeDue(state, new Date(pass))) continue;
      steps.push(minute - last);
      last = minute;
      // The first probe after the outage closes the breaker.
      if (minute > outageMinutes) return steps;
      state = afterTransportFailure(state, new Date(pass + latency));
    }
  }

  it.each([
    [5, 200, 0.75],
    [10, 200, 0.75],
    [14, 200, 0.75],
    [5, 10_000, 0.75],
    [14, 10_000, 0.75],
    [45, 200, 0.4],
  ])(
    "spreads the servers over the passes after %i minutes (%i ms per answer)",
    (outage, latency, most) => {
      // Every server saw the outage begin at the same moment.
      const servers = Array.from({ length: 2000 }, () =>
        probeSteps(outage, latency),
      );
      const back = new Map<number, number>();
      for (const steps of servers) {
        const minute = steps.reduce((sum, step) => sum + step, 0);
        back.set(minute, (back.get(minute) ?? 0) + 1);
      }
      expect(Math.max(...back.values()) / servers.length).toBeLessThan(most);
      // Never rarer than every other pass at first, every sixth later: what
      // a fixed minute and a fixed five minutes came to.
      const slowest = Math.max(...servers.flat());
      expect(slowest).toBeLessThanOrEqual(outage < 15 ? 2 : 6);
    },
  );

  it("counts only unexplained gateway failures as transport failures", () => {
    expect(
      isTransportLikeStatus(503, null, { error: "relay_misconfigured" }),
    ).toBe(true);
    expect(isTransportLikeStatus(503, 30, null)).toBe(false);
    expect(isTransportLikeStatus(503, null, { retryAfter: 5 })).toBe(false);
    expect(isTransportLikeStatus(429, null, null)).toBe(false);
    expect(isTransportLikeStatus(404, null, null)).toBe(false);
  });
});

describe("sender keys", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const day = 24 * 3600 * 1000;

  it("publishes the previous key for 30 days after a rotation, then drops it", () => {
    const row = {
      senderPublicKey: "cur",
      previousSenderPublicKey: "prev",
      previousRetiredAt: new Date(now.getTime() - 29 * day),
    };
    expect(publishedSenderKeys(row, now)).toEqual([
      { publicKey: "cur", status: "current" },
      { publicKey: "prev", status: "previous" },
    ]);
    expect(
      publishedSenderKeys(
        { ...row, previousRetiredAt: new Date(now.getTime() - 31 * day) },
        now,
      ),
    ).toEqual([{ publicKey: "cur", status: "current" }]);
  });

  it("announces the next key a year less 7 days after the current one", () => {
    const at = (days: number) => ({
      senderCreatedAt: new Date(now.getTime() - days * day),
    });
    expect(senderKeyDue(at(357), now)).toBe(false);
    expect(senderKeyDue(at(358), now)).toBe(true);
    expect(senderKeyDue({ ...at(400), nextSenderPublicKey: "n" }, now)).toBe(
      false,
    );
  });

  it("publishes at most three keys: next, current, previous", () => {
    expect(
      publishedSenderKeys(
        {
          senderPublicKey: "cur",
          nextSenderPublicKey: "nxt",
          previousSenderPublicKey: "prev",
          previousRetiredAt: new Date(now.getTime() - day),
        },
        now,
      ),
    ).toEqual([
      { publicKey: "nxt", status: "next" },
      { publicKey: "cur", status: "current" },
      { publicKey: "prev", status: "previous" },
    ]);
  });

  it("derives a 22-character collapse id that differs per device", () => {
    const secret = Buffer.alloc(32, 7);
    const a = collapseIdFor(secret, "0f".repeat(32), "intake-m1-1");
    const b = collapseIdFor(secret, "1f".repeat(32), "intake-m1-1");
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(a).not.toBe(b);
    expect(collapseIdFor(secret, "0f".repeat(32), "intake-m1-1")).toBe(a);
  });
});

describe("binding statement", () => {
  const bind = vectors.statements.find(
    (s: { name: string }) => s.name === "bind",
  );
  const binding = {
    bindingKey: bind.publicKey as string,
    statement: {
      instanceId: keys.instanceId,
      tokenTag: vectors.tokenTags[0].tokenTag as string,
      kind: "device" as const,
      seq: 7,
      iat: vectors.constants.now as number,
    },
    signature: bind.signature as string,
  };
  const config = { host: vectors.constants.host as string };

  it("accepts the vector statement for its instance and token", () => {
    expect(
      checkBindingStatement(
        binding,
        keys.apnsToken,
        { instanceId: keys.instanceId },
        config,
      ),
    ).toBeNull();
  });

  it("refuses another instance, another token, a forged signature, no registration", () => {
    expect(
      checkBindingStatement(
        binding,
        keys.apnsToken,
        { instanceId: "00000000-0000-4000-8000-000000000000" },
        config,
      ),
    ).toBe("instance_mismatch");
    expect(
      checkBindingStatement(
        binding,
        "aa".repeat(32),
        { instanceId: keys.instanceId },
        config,
      ),
    ).toBe("token_mismatch");
    expect(
      checkBindingStatement(
        { ...binding, statement: { ...binding.statement, seq: 8 } },
        keys.apnsToken,
        { instanceId: keys.instanceId },
        config,
      ),
    ).toBe("bad_signature");
    expect(checkBindingStatement(binding, keys.apnsToken, null, config)).toBe(
      "relay_not_offered",
    );
  });

  it("maps every bind answer onto a state, never a deletion", () => {
    expect(stateAfterBind(201, undefined)).toBe("bound");
    expect(stateAfterBind(200, undefined)).toBe("bound");
    expect(stateAfterBind(409, "binding_conflict")).toBe("conflict");
    expect(stateAfterBind(401, "stale_timestamp")).toBe("rebind_needed");
    expect(stateAfterBind(null, null)).toBe("rebind_needed");
    expect(stateAfterBind(403, "binding_refused")).toBe("none");
    expect(stateAfterBind(422, "env_unsupported")).toBe("none");
  });

  it("asks for another try when the relay could not take the binding just now", () => {
    // `none` reads as "not available" in the app and ended the attempt for
    // good, although the relay was only busy, paused or over a limit.
    expect(stateAfterBind(429, "binding_quota")).toBe("rebind_needed");
    expect(stateAfterBind(429, "instance_rate")).toBe("rebind_needed");
    expect(stateAfterBind(503, "storage_unavailable")).toBe("rebind_needed");
    expect(stateAfterBind(503, "maintenance")).toBe("rebind_needed");
  });
});

describe("what travels over the relay", () => {
  const base = {
    title: "T",
    message: "M",
    metadata: { url: "/x", medicationId: "m1" },
  };

  it("keeps only the reminder the app plans itself off the relay", () => {
    // The released app plans the mood reminder and leaves check-ups,
    // appointments, a series running out and the cycle to the server.
    const carried = (eventType: string) =>
      relayCarries({ ...base, eventType }, { id: "d1" }, undefined);
    expect(carried("MOOD_REMINDER")).toBe(false);
    for (const eventType of [
      "MEASUREMENT_REMINDER",
      "CYCLE_PERIOD_SOON",
      "CYCLE_PERIOD_CONFIRM",
      "CYCLE_FERTILE_SOON",
    ]) {
      expect(carried(eventType), eventType).toBe(true);
    }
  });

  it("carries a medication reminder only to a device the dispatch resolved as server-delivered", () => {
    const p = { ...base, eventType: "MEDICATION_REMINDER" };
    const resolved = new Set(["server-delivered"]);
    expect(relayCarries(p, { id: "server-delivered" }, resolved)).toBe(true);
    expect(relayCarries(p, { id: "local" }, resolved)).toBe(false);
    // Without the dispatch's decision the relay carries it nowhere.
    expect(relayCarries(p, { id: "server-delivered" }, undefined)).toBe(false);
    expect(
      relayCarries(
        { ...base, eventType: "MEDICATION_LOW_STOCK" },
        { id: "local" },
        undefined,
      ),
    ).toBe(true);
  });

  it("seals no URL and sets Time Sensitive only inside the envelope", () => {
    const m = alertMessage({ ...base, eventType: "MEDICATION_REMINDER" });
    expect(m.data).toEqual({ medicationId: "m1" });
    expect(m.ui?.level).toBe("time-sensitive");
    expect(m.lifetimeSeconds).toBe(15 * 60);
    expect(
      alertMessage({ ...base, eventType: "MEDICATION_LOW_STOCK" }).ui?.level,
    ).toBe("active");
  });

  it("makes a security alert time-sensitive and keeps other urgent types active", () => {
    const security = alertMessage({
      ...base,
      eventType: "SECURITY_ALERT",
      metadata: { securityKind: "passkey_added" },
    });
    expect(security.ui?.level).toBe("time-sensitive");
    expect(security.type).toBe("SECURITY_ALERT");
    expect(security.data).toEqual({ securityKind: "passkey_added" });
    expect(
      alertMessage({ ...base, eventType: "SYSTEM_ALERT", urgent: true }).ui
        ?.level,
    ).toBe("time-sensitive");
    // The receiver accepts time-sensitive only for the listed types.
    expect(
      alertMessage({ ...base, eventType: "SEIZURE_CLUSTER", urgent: true }).ui
        ?.level,
    ).toBe("active");
    expect(
      relayCarries(
        { ...base, eventType: "SECURITY_ALERT" },
        { id: "d1" },
        undefined,
      ),
    ).toBe(true);
  });
});

describe("the template a sealed alert names", () => {
  const base = { title: "T", message: "M" };
  const alerts = EVENT_TYPES.filter(isSentEventType).filter(
    (type) => type !== "MEDICATION_INTAKE_SYNC",
  );

  it("is one the released app shows with its text, for every event type", () => {
    expect(alerts.length).toBeGreaterThan(15);
    for (const eventType of alerts) {
      for (const discreet of [false, true]) {
        const m = alertMessage({ ...base, eventType, discreet });
        expect(APP_ALERT_TEMPLATES, `${eventType} ${discreet}`).toContain(
          m.type,
        );
        expect(m.text?.title).toBe("T");
      }
    }
  });

  it("keeps the event's own name for the stack and the category", () => {
    const m = alertMessage({ ...base, eventType: "SEIZURE_CLUSTER" });
    expect(m).toMatchObject({
      type: "REMINDER",
      text: { title: "T", body: "M" },
      ui: { thread: "SEIZURE_CLUSTER", category: "SEIZURE_CLUSTER" },
    });
    // Discreet: neither names the cycle.
    expect(
      alertMessage({
        ...base,
        eventType: "CYCLE_PERIOD_SOON",
        discreet: true,
      }).ui,
    ).toMatchObject({ thread: "REMINDER", category: "REMINDER" });
  });

  it("names no medication where the phone's own switch cannot hide it", () => {
    const m = alertMessage({
      title: "Kim marked a dose",
      message: "Ibuprofen: marked as taken by Kim.",
      eventType: "SHARED_RECORD_INTAKE",
      metadata: { medicationId: "m1" },
    });
    expect(m.text).toEqual({ title: "Kim marked a dose" });
    // `REMINDER` with a medication and a slot reads as a dose to answer.
    expect(m.data).toEqual({ medicationId: "m1" });
  });
});

describe("MEASUREMENT_ANOMALY over the relay", () => {
  const base = { title: "T", message: "M" };

  it("seals the metric's name for the app, never the url or a value", () => {
    const anomaly = alertMessage({
      ...base,
      eventType: "MEASUREMENT_ANOMALY",
      metadata: {
        metric: "RESTING_HEART_RATE",
        breakDate: "2026-11-20",
        url: "/insights/heart",
      },
    });
    expect(anomaly.data).toEqual({ metric: "RESTING_HEART_RATE" });
    const odd = alertMessage({
      ...base,
      eventType: "MEASUREMENT_ANOMALY",
      metadata: { metric: 72 },
    });
    expect(odd.data).toEqual({});
  });
});

describe("relay configuration", () => {
  it("is unavailable without pinned keys and refuses plain http", () => {
    // The hosted relay ships its keys pinned; an operator's own relay has none
    // until PUSH_RELAY_KEYS names them.
    expect(relayConfig({}).available).toBe(true);
    expect(
      relayConfig({ PUSH_RELAY_URL: "https://relay.example.org" })
        .unavailableReason,
    ).toBe("keys_unpinned");
    expect(relayConfig({ PUSH_RELAY_MODE: "off" }).unavailableReason).toBe(
      "mode_off",
    );
    expect(
      relayConfig({
        PUSH_RELAY_URL: "http://relay.example.org",
        PUSH_RELAY_KEYS: "x",
      }).unavailableReason,
    ).toBe("invalid_url");
    const relayKey = vectors.statements.find(
      (s: { name: string }) => s.name === "response",
    ).publicKey;
    const ok = relayConfig({
      PUSH_RELAY_URL: "https://Relay.Example.org/",
      PUSH_RELAY_KEYS: relayKey,
    });
    expect(ok.available).toBe(true);
    expect(ok.host).toBe("relay.example.org");
    expect(ok.origin).toBe("https://relay.example.org");
  });
});
