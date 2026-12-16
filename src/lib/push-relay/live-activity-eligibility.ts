/**
 * What the relay may do to a device's Live Activities now: start, update,
 * end ({@link laVerdict}). The one place the operator's switch and the
 * device's Live Activity consent decide anything; the pass
 * (`live-activity.ts`) and every relay end read it. Kept apart from the
 * sender so reading it sends nothing.
 *
 * An end needs only the relay's reach. Withdrawing the consent or turning the
 * switch off stops starts and updates, never the end of what already runs:
 * an Activity nobody updates any more would stay on the lock screen.
 *
 * The answer never depends on the way the device's ordinary pushes take
 * (`routeFor`): a server with its own APNs key and a relay registration sends
 * a bound device's alerts and syncs over its key, and its relay Activities
 * over the relay.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { liveActivityRelayEnabled } from "@/lib/push-relay/config";
import { fromBase64Url } from "@/lib/push-relay/encoding";
import { laStartTokenUsable } from "@/lib/push-relay/live-activity-start-token";
import {
  relayReachable,
  type PushContext,
  type RoutableDevice,
} from "@/lib/push-relay/route-device";

type LaEligibleDevice = RoutableDevice & {
  liveActivityConsentAt: Date | null;
  relayBindingKey: string | null;
};

/**
 * What keeps `device` from a relay start or update now, or null when nothing
 * does, in the order an operator and a person can fix it:
 *
 * - `switch_off`: the operator's `PUSH_RELAY_LIVE_ACTIVITY` is off;
 * - `not_bound`: the relay does not reach the device ({@link relayReachable}:
 *   this server is not registered, or the device is not bound with its relay
 *   consent and binding key);
 * - `no_consent`: the device has not given its Live Activity consent.
 *
 * Which way the device's ordinary pushes take plays no part: a server with
 * its own APNs key still starts its Activities over the relay.
 */
export type LaRelayBlock = "switch_off" | "not_bound" | "no_consent";

export function laRelayBlock(
  device: LaEligibleDevice,
  ctx: Pick<PushContext, "registration" | "keys">,
): LaRelayBlock | null {
  if (!liveActivityRelayEnabled()) return "switch_off";
  if (!laRelayCanEnd(device, ctx)) return "not_bound";
  if (device.liveActivityConsentAt === null) return "no_consent";
  return null;
}

/**
 * Whether the relay can end an Activity on `device`: it reaches the device
 * ({@link relayReachable}) and holds its binding key. Neither the switch nor
 * the Live Activity consent plays a part.
 */
export function laRelayCanEnd(
  device: RoutableDevice & { relayBindingKey: string | null },
  ctx: Pick<PushContext, "registration" | "keys">,
): boolean {
  return (
    relayReachable(device, ctx) &&
    fromBase64Url(device.relayBindingKey ?? "", 32) !== null
  );
}

/**
 * Whether the relay can start an Activity on `device` now, as the pass logs
 * it: `ready`, the first {@link LaRelayBlock}, or
 * `no_start_token` when the device holds no push-to-start token the relay
 * still takes. The start reads the same two checks.
 */
export type LiveActivityStartState = "ready" | LaRelayBlock | "no_start_token";

export function liveActivityStartState(
  device: Parameters<typeof laRelayBlock>[0] &
    Parameters<typeof laStartTokenUsable>[0],
  ctx: Pick<PushContext, "registration" | "keys">,
  now: Date,
): LiveActivityStartState {
  const block = laRelayBlock(device, ctx);
  if (block) return block;
  return laStartTokenUsable(device, now) ? "ready" : "no_start_token";
}

/** A device not seen for longer gets no Live Activity start, and no rebind. */
export const LA_DEVICE_IDLE_MS = 14 * 24 * 3600_000;

/**
 * Whether nobody has used `device` for {@link LA_DEVICE_IDLE_MS}
 * (`Device.lastSeen`, which every request on its sign-in token moves). A
 * phone put in a drawer keeps its binding and its push-to-start token, and
 * each start would spend the relay's quota on an Activity nobody sees. The
 * rebind nudge reads the same rule (`rebind-nudge.ts`).
 */
export function laDeviceIdle(device: { lastSeen: Date }, now: Date): boolean {
  return now.getTime() - device.lastSeen.getTime() > LA_DEVICE_IDLE_MS;
}

/**
 * What the pass adds to {@link liveActivityStartState} once the relay may
 * start on the device: `device_idle` ({@link laDeviceIdle}: no start),
 * `binding_provisional` (the binding is not proven active, so the relay
 * would refuse every Live Activity push: no start, update or end, and the
 * activating push goes instead; `binding-proof.ts`), and
 * `relay_consent_missing` (the device gave its Live Activity consent, but the
 * relay is not known to hold it for the current binding, so it would refuse
 * every start and update: none goes until the device signs it again;
 * `laConsentsHeld`).
 */
export type LaDeviceHold =
  "device_idle" | "binding_provisional" | "relay_consent_missing";

/**
 * The {@link LaDeviceHold} of a device the verdict lets through, or null:
 * idle first, then a binding not proven active, then a consent the relay is
 * not known to hold. The pass and the admin diagnostic both read it.
 */
export function laDeviceHold(
  device: { lastSeen: Date },
  now: Date,
  bindingProven: boolean,
  consentHeld: boolean,
): LaDeviceHold | null {
  if (laDeviceIdle(device, now)) return "device_idle";
  if (!bindingProven) return "binding_provisional";
  return consentHeld ? null : "relay_consent_missing";
}

/** What the relay may do to `device`'s Live Activities now. */
export interface LaVerdict {
  start: boolean;
  update: boolean;
  end: boolean;
}

export function laVerdict(
  device: Parameters<typeof liveActivityStartState>[0],
  ctx: Pick<PushContext, "registration" | "keys">,
  now: Date,
): LaVerdict {
  const state = liveActivityStartState(device, ctx, now);
  return {
    start: state === "ready",
    update: state === "ready" || state === "no_start_token",
    end: laRelayCanEnd(device, ctx),
  };
}

/**
 * The devices the pass visits: every one the relay may reach that has a
 * Live Activity consent or a registered Activity. One without the consent,
 * or on a server whose switch is off, is visited only to end what runs.
 */
export const LA_PASS_DEVICE_WHERE: Prisma.DeviceWhereInput = {
  relayState: "bound",
  relayConsentAt: { not: null },
  apnsToken: { not: null },
  pushKeyPublic: { not: null },
  OR: [
    { liveActivityConsentAt: { not: null } },
    { liveActivities: { some: {} } },
  ],
};

/**
 * Whether a lost relay binding costs anyone a Live Activity: the operator's
 * switch is on. The rebind nudge (`rebind-nudge.ts`) asks it before it wakes
 * a device.
 */
export function laRebindWanted(): boolean {
  return liveActivityRelayEnabled();
}

/**
 * The devices whose Live Activities a fresh relay binding would bring back:
 * the Live Activity consent is given, and the binding is lost (never `bound`,
 * no bind time). A `conflict` is the relay's own challenge to settle.
 */
export const LA_REBIND_DEVICE_WHERE: Prisma.DeviceWhereInput = {
  liveActivityConsentAt: { not: null },
  relayState: { in: ["none", "rebind_needed"] },
  relayBoundAt: null,
};

/** The relay's answer to a start or update of a binding without the consent. */
const LA_CONSENT_REQUIRED = "liveactivity_consent_required";

/**
 * The ids of the devices whose Live Activity consent the relay is known to
 * hold: it took the consent since this server last bound the device
 * (`liveActivityConsentAt` at or after `relayBoundAt`; the consent is stored
 * only once the relay answered 200), and refused no start or update for want
 * of it since. A re-bind, or a binding the relay reported lost, leaves the
 * consent unknown until the device signs `hl-la-consent-v1` again: a
 * signature by the binding key cannot be replayed, its `iat` holds for 300 s.
 */
export async function laConsentsHeld(
  deviceIds: readonly string[],
): Promise<Set<string>> {
  const held = new Set<string>();
  if (deviceIds.length === 0) return held;
  const devices = await prisma.device.findMany({
    where: {
      id: { in: [...deviceIds] },
      relayBoundAt: { not: null },
      liveActivityConsentAt: { not: null },
    },
    select: { id: true, relayBoundAt: true, liveActivityConsentAt: true },
  });
  const taken = devices.filter(
    (d) =>
      d.relayBoundAt &&
      d.liveActivityConsentAt &&
      d.liveActivityConsentAt >= d.relayBoundAt,
  );
  if (taken.length === 0) return held;
  const refused = await prisma.pushRelayDelivery.groupBy({
    by: ["deviceId"],
    where: {
      deviceId: { in: taken.map((d) => d.id) },
      pushClass: "liveactivity",
      reason: LA_CONSENT_REQUIRED,
    },
    _max: { createdAt: true },
  });
  const refusedAt = new Map(refused.map((r) => [r.deviceId, r._max.createdAt]));
  for (const d of taken) {
    const at = refusedAt.get(d.id);
    if (!at || at < (d.liveActivityConsentAt as Date)) held.add(d.id);
  }
  return held;
}

/** {@link laConsentsHeld} for one device. */
export async function laConsentHeld(deviceId: string): Promise<boolean> {
  return (await laConsentsHeld([deviceId])).has(deviceId);
}
