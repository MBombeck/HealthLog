/**
 * The Live Activity fields of `POST /api/devices`, beside the relay fields
 * (`device-registration.ts`):
 *
 * - `liveActivityConsent { textVersion, iat, signature }`: the device's
 *   `hl-la-consent-v1`. Checked here against the device's binding key, this
 *   instance and the device token, then passed on unchanged to the relay
 *   (`POST /v1/bindings/liveactivity`), which records it with the binding.
 *   It counts only once the relay took it: the relay refuses a start or
 *   update without it. The statement's `iat` must be within 300 s, so it is
 *   passed on at once and never kept for later.
 * - `liveActivityWithdraw { iat, signature }`: the device's
 *   `hl-la-withdraw-v1`. Checked the same way; the consent is dropped here
 *   and at the relay (`DELETE /v1/bindings/liveactivity`). The app may also
 *   send the same statement to the relay directly.
 * - `liveActivityStart { token, statement, signature } | null`: the
 *   ActivityKit push-to-start token and the device's `hl-la-start-v1` over
 *   it (`statement.laTokenTag` is the start token's tag). Kept and handed to
 *   the relay only inside a start push.
 *
 * All three need a device that is bound to the relay with the relay consent:
 * the binding key is what signs them.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import { endRelayStartedActivities } from "@/lib/push-relay/live-activity-relay-end";
import { relayConfig } from "@/lib/push-relay/config";
import { markBindingUnknown } from "@/lib/push-relay/relay-state";
import { tokenTagHex } from "@/lib/push-relay/encoding";
import { loadRegistration, relayCall } from "@/lib/push-relay/registration";
import {
  activityText,
  laConsentText,
  laStartText,
  laWithdrawText,
  verifyEncoded,
} from "@/lib/push-relay/statements";

/** How far a consent or withdrawal `iat` may lie from this server's clock. */
const SKEW_S = 300;
/** The relay accepts a start statement at most 30 days old. */
const START_MAX_AGE_S = 30 * 24 * 3600;
/** The relay accepts an update or end statement at most 12 hours old. */
const ACTIVITY_MAX_AGE_S = 12 * 3600;

export interface LiveActivityInput {
  apnsToken?: string;
  relayBinding?: { bindingKey: string };
  relayConsent?: { granted: boolean };
  liveActivityConsent?: { textVersion: string; iat: number; signature: string };
  liveActivityWithdraw?: { iat: number; signature: string };
  liveActivityStart?: {
    token: string;
    statement: {
      instanceId: string;
      tokenTag: string;
      laTokenTag: string;
      iat: number;
    };
    signature: string;
  } | null;
}

export type LiveActivityRefusal =
  | "relay_consent_required"
  | "instance_mismatch"
  | "token_mismatch"
  | "bad_signature"
  | "statement_stale";

/**
 * Check the Live Activity statements against the device's binding key, this
 * instance and the device token. Returns the refusal, if any.
 */
export async function checkLiveActivityFields(
  input: LiveActivityInput,
  stored: {
    apnsToken: string | null;
    relayConsentAt?: Date | null;
    relayBindingKey?: string | null;
  } | null,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<LiveActivityRefusal | null> {
  const consent = input.liveActivityConsent;
  const withdraw = input.liveActivityWithdraw;
  const start = input.liveActivityStart;
  if (!consent && !withdraw && !start) return null;
  const bindingKey = input.relayBinding?.bindingKey ?? stored?.relayBindingKey;
  const relayConsented =
    input.relayConsent?.granted === true ||
    (Boolean(stored?.relayConsentAt) && input.relayConsent?.granted !== false);
  const apnsToken = input.apnsToken ?? stored?.apnsToken;
  if (!bindingKey || !relayConsented || !apnsToken) {
    return "relay_consent_required";
  }
  const config = relayConfig();
  const registration = config.available ? await loadRegistration(config) : null;
  const instanceId = registration?.instanceId;
  if (!instanceId) return "relay_consent_required";
  const tokenTag = tokenTagHex(apnsToken) as string;
  const base = { host: config.host, instanceId, tokenTag };
  if (consent) {
    if (Math.abs(consent.iat - nowS) > SKEW_S) return "statement_stale";
    const text = laConsentText({ ...base, ...consent });
    if (!verifyEncoded(bindingKey, text, consent.signature)) {
      return "bad_signature";
    }
  }
  if (withdraw) {
    if (Math.abs(withdraw.iat - nowS) > SKEW_S) return "statement_stale";
    const text = laWithdrawText({ ...base, iat: withdraw.iat });
    if (!verifyEncoded(bindingKey, text, withdraw.signature)) {
      return "bad_signature";
    }
  }
  if (start) {
    const st = start.statement;
    if (st.instanceId !== instanceId) return "instance_mismatch";
    if (
      st.tokenTag !== tokenTag ||
      st.laTokenTag !== tokenTagHex(start.token.toLowerCase())
    ) {
      return "token_mismatch";
    }
    if (st.iat > nowS + SKEW_S || nowS - st.iat > START_MAX_AGE_S) {
      return "statement_stale";
    }
    const text = laStartText({
      ...base,
      startTokenTag: st.laTokenTag,
      iat: st.iat,
    });
    if (!verifyEncoded(bindingKey, text, start.signature)) {
      return "bad_signature";
    }
  }
  return null;
}

/** One `liveActivityTokens` entry, as far as its statement goes. */
export interface ActivityProofEntry {
  token: string;
  statement?: {
    instanceId: string;
    tokenTag: string;
    laTokenTag: string;
    iat: number;
  };
  signature?: string;
}

/** A `liveActivityTokens` entry whose statement does not hold. */
export interface RefusedActivityProof {
  index: number;
  refusal: Exclude<LiveActivityRefusal, "relay_consent_required">;
}

/**
 * Check each `hl-activity-v1` statement on `liveActivityTokens` exactly as
 * the relay will (`VerifyActivity`): this instance, the device token, the
 * Activity's own token, an `iat` neither ahead of the clock nor older than
 * the relay's window, and a signature by the binding key this server will
 * send with the update or end. A statement that does not hold is taken off
 * its entry, which still registers its Activity, and returned: the relay
 * would refuse every push carrying it (`403 activity_refused`), so keeping
 * it only produced refusals.
 *
 * The key is the one this request binds, else the one the device row holds.
 * Without a key or a registered instance nothing is checked or taken off:
 * no relay push carries the statements then.
 */
export async function checkActivityProofs(
  input: LiveActivityInput & { liveActivityTokens?: ActivityProofEntry[] },
  stored: { apnsToken: string | null; relayBindingKey?: string | null } | null,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<RefusedActivityProof[]> {
  const entries = input.liveActivityTokens;
  if (!entries?.some((e) => e.statement && e.signature)) return [];
  const bindingKey = input.relayBinding?.bindingKey ?? stored?.relayBindingKey;
  const apnsToken = input.apnsToken ?? stored?.apnsToken;
  if (!bindingKey || !apnsToken) return [];
  const config = relayConfig();
  const registration = config.available ? await loadRegistration(config) : null;
  const instanceId = registration?.instanceId;
  if (!instanceId) return [];
  const tokenTag = tokenTagHex(apnsToken) as string;
  const refused: RefusedActivityProof[] = [];
  entries.forEach((entry, index) => {
    const st = entry.statement;
    if (!st || !entry.signature) return;
    const refusal = activityProofRefusal(
      st,
      entry.signature,
      entry.token,
      { host: config.host, instanceId, tokenTag, bindingKey },
      nowS,
    );
    if (!refusal) return;
    refused.push({ index, refusal });
    delete entry.statement;
    delete entry.signature;
  });
  return refused;
}

function activityProofRefusal(
  st: NonNullable<ActivityProofEntry["statement"]>,
  signature: string,
  laToken: string,
  base: {
    host: string;
    instanceId: string;
    tokenTag: string;
    bindingKey: string;
  },
  nowS: number,
): RefusedActivityProof["refusal"] | null {
  if (st.instanceId !== base.instanceId) return "instance_mismatch";
  if (
    st.tokenTag !== base.tokenTag ||
    st.laTokenTag !== tokenTagHex(laToken.toLowerCase())
  ) {
    return "token_mismatch";
  }
  if (st.iat > nowS + SKEW_S || nowS - st.iat > ACTIVITY_MAX_AGE_S) {
    return "statement_stale";
  }
  const text = activityText({
    host: base.host,
    instanceId: base.instanceId,
    tokenTag: base.tokenTag,
    laTokenTag: st.laTokenTag,
    iat: st.iat,
  });
  return verifyEncoded(base.bindingKey, text, signature)
    ? null
    : "bad_signature";
}

/** The UTC day the relay stores with a consent. */
function utcDay(date: Date): string {
  // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the relay protocol keeps consent days in UTC
  return date.toISOString().slice(0, 10);
}

/**
 * Pass a checked consent on to the relay; true when the relay took it. A
 * `404 binding_unknown` means the relay lost the binding: the device is
 * asked to bind again ({@link markBindingUnknown}), and sends the consent
 * with that binding.
 */
async function forwardConsent(
  device: { id: string; apnsToken: string; relayBindingKey: string },
  consent: { textVersion: string; iat: number; signature: string },
): Promise<boolean> {
  const config = relayConfig();
  const registration = config.available ? await loadRegistration(config) : null;
  if (!registration) return false;
  const result = await relayCall(
    registration,
    "POST",
    "/v1/bindings/liveactivity",
    {
      token: device.apnsToken.toLowerCase(),
      bindingKey: device.relayBindingKey,
      consent: {
        textVersion: consent.textVersion,
        day: utcDay(new Date()),
        iat: consent.iat,
      },
      signature: consent.signature,
    },
    config,
  );
  const status = result.kind === "transport" ? 0 : result.status;
  getEvent()?.addMeta("push_relay_la_consent_status", status);
  if (
    result.kind === "response" &&
    result.status === 404 &&
    result.body?.error === "binding_unknown"
  ) {
    await markBindingUnknown(device.id);
  }
  return status === 200;
}

/** Drop the consent at the relay; the relay answers 204 for any token. */
async function removeConsentAtRelay(apnsToken: string): Promise<void> {
  const config = relayConfig();
  const registration = config.available ? await loadRegistration(config) : null;
  if (!registration) return;
  const result = await relayCall(
    registration,
    "DELETE",
    "/v1/bindings/liveactivity",
    { token: apnsToken.toLowerCase() },
    config,
  );
  getEvent()?.addMeta(
    "push_relay_la_withdraw_status",
    result.kind === "transport" ? 0 : result.status,
  );
}

/**
 * End the relay-started Activities ahead of a withdrawal, best effort. The
 * withdrawal is the user's decision and is stored whatever happens here: a
 * failed end is a warning on the request and an error line for the
 * operator, never the request's failure. The Activities it leaves running
 * stop on their own at the system's Live Activity lifetime.
 */
export async function endRelayStartedActivitiesBeforeWithdrawal(
  deviceId: string,
): Promise<void> {
  try {
    await endRelayStartedActivities(deviceId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    getEvent()?.addWarning(`live_activity_withdraw_end_failed: ${message}`);
    console.error("live_activity_withdraw_end_failed", { deviceId, message });
  }
}

/** Write the checked Live Activity fields onto the device. */
export async function applyLiveActivityFields(
  deviceId: string,
  input: LiveActivityInput,
): Promise<void> {
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: { apnsToken: true, relayBindingKey: true, relayState: true },
  });
  if (!device?.apnsToken) return;
  if (input.liveActivityWithdraw) {
    // What the relay started ends first, while the relay still holds the
    // consent: nothing updates it once the consent is gone.
    await endRelayStartedActivitiesBeforeWithdrawal(deviceId);
    await prisma.device.update({
      where: { id: deviceId },
      data: { liveActivityConsentAt: null, liveActivityConsentVersion: null },
    });
    await removeConsentAtRelay(device.apnsToken);
  } else if (
    input.liveActivityConsent &&
    device.relayBindingKey &&
    device.relayState === "bound"
  ) {
    const taken = await forwardConsent(
      {
        id: deviceId,
        apnsToken: device.apnsToken,
        relayBindingKey: device.relayBindingKey,
      },
      input.liveActivityConsent,
    );
    if (taken) {
      await prisma.device.update({
        where: { id: deviceId },
        data: {
          liveActivityConsentAt: new Date(),
          liveActivityConsentVersion: input.liveActivityConsent.textVersion,
        },
      });
    }
  }
  if (input.liveActivityStart === null) {
    await prisma.device.update({
      where: { id: deviceId },
      data: clearedStartFields(),
    });
  } else if (input.liveActivityStart) {
    await prisma.device.update({
      where: { id: deviceId },
      data: {
        laStartToken: input.liveActivityStart.token.toLowerCase(),
        laStartStatement: input.liveActivityStart.statement,
        laStartSignature: input.liveActivityStart.signature,
      },
    });
  }
}

/** The push-to-start fields of a device, cleared. */
export function clearedStartFields() {
  return {
    laStartToken: null,
    laStartStatement: Prisma.DbNull,
    laStartSignature: null,
  };
}
