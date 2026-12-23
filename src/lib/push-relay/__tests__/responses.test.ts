/**
 * A value this server does not know never costs it the whole answer.
 *
 * The enums of the relay's answers were closed here and copied by hand, and
 * one the relay documents (`scope: "activity"`) was missing: a batch with one
 * such item failed the shape check as a whole, so nineteen accepted pushes
 * read as "the relay was not reached". Every value of the relay's
 * specification (`spec/relay-api.yaml`, relay 1.0.13) passes here, and so
 * does one no release has yet: read as the neutral value where the server
 * acts on it, left out otherwise. What stays strict is the shape: lengths,
 * characters and types.
 */
import { describe, expect, it } from "vitest";

import { parseRelayBody } from "@/lib/push-relay/responses";
import { relayStatusOf } from "@/lib/push-relay/relay-status";

const SCOPES = ["device", "activity", "instance", "tier", "global"];
const TIERS = ["probation", "standard", "suspended", "revoked"];
const STATES = ["ok", "degraded", "maintenance", "misconfigured"];
const LEVELS = ["info", "planned", "action_required"];
const ERRORS =
  "not_found, nonce_required, length_required, too_large, too_many_items, invalid_item, env_unsupported, unknown_instance, stale_timestamp, bad_signature, replayed, instance_revoked, instance_suspended, invite_required, binding_refused, challenge_refused, binding_unknown, activity_refused, liveactivity_consent_required, key_in_use, binding_conflict, min_server_version, instance_rate, binding_quota, device_quota, global, overloaded, storage_unavailable, registration_paused, maintenance, relay_misconfigured, apns_unavailable, internal, wallet_manifest_invalid".split(
    ", ",
  );

const push = (item: Record<string, unknown>) =>
  parseRelayBody("POST", "/v1/push", 200, {
    results: [
      { ref: "a", status: 200, result: "accepted" },
      { ref: "b", status: 429, error: "device_quota", ...item },
    ],
  });
const status = (body: Record<string, unknown>) =>
  parseRelayBody("GET", "/v1/status", 200, { state: "ok", ...body });

describe("the relay's documented values", () => {
  it.each(SCOPES)("scope %s", (scope) => {
    expect(push({ scope, retryAfter: 60 })).toMatchObject({
      results: [{ result: "accepted" }, { scope, retryAfter: 60 }],
    });
    expect(
      parseRelayBody("POST", "/v1/push", 429, {
        error: "global",
        scope,
        retryAfter: 60,
      }),
    ).toMatchObject({ error: "global", retryAfter: 60 });
  });

  it.each(ERRORS)("error %s", (error) => {
    expect(parseRelayBody("POST", "/v1/push", 403, { error })).toMatchObject({
      error,
    });
    expect(push({ error })).not.toBe("invalid");
  });

  it.each(STATES)("state %s", (state) => {
    expect(status({ state })).toMatchObject({ state });
  });

  it.each(TIERS)("tier %s", (tier) => {
    expect(status({ tier })).toMatchObject({ tier });
  });

  it.each(LEVELS)("notice level %s", (level) => {
    expect(status({ notice: { id: "x", level } })).toMatchObject({
      notice: { id: "x", level },
    });
  });
});

describe("a value a newer relay brings", () => {
  it("keeps every item of a batch", () => {
    const body = push({ scope: "household", retryAfter: 60 });
    expect(body).toMatchObject({
      results: [
        { ref: "a", result: "accepted" },
        { ref: "b", error: "device_quota", retryAfter: 60 },
      ],
    });
  });

  it("reads an unknown relay state as degraded", () => {
    const body = status({ state: "draining" });
    expect(body).toMatchObject({ state: "degraded" });
    expect(
      relayStatusOf(body as Record<string, unknown>, new Date())?.state,
    ).toBe("degraded");
  });

  it("leaves an unknown tier and notice level out", () => {
    const body = status({
      tier: "trusted",
      notice: { id: "x", level: "urgent" },
    }) as Record<string, unknown>;
    expect(body.tier).toBeUndefined();
    expect(body.notice).toMatchObject({ id: "x" });
    expect((body.notice as { level?: string }).level).toBeUndefined();
  });

  it("takes a binding state it does not know", () => {
    expect(
      parseRelayBody("POST", "/v1/bindings", 201, { state: "warming" }),
    ).toMatchObject({ state: "warming" });
  });
});

describe("the shape stays checked", () => {
  it.each([
    ["a scope that is no word", push({ scope: "<b>" })],
    ["a scope that is no text", push({ scope: 7 })],
    ["a status without a state", parseRelayBody("GET", "/v1/status", 200, {})],
    ["a state that is no word", status({ state: "x".repeat(41) })],
    ["an error that is no word", push({ error: "Not A Code" })],
  ])("%s", (_name, body) => {
    expect(body).toBe("invalid");
  });
});
