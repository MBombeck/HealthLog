/**
 * The rebind nudge: one silent push over this server's own APNs key that
 * wakes an app whose relay binding is missing, so it registers again.
 *
 * Why. A Live Activity starts only over the relay, and only on a device that
 * is bound with its relay consent (`live-activity-eligibility.ts`). A device
 * whose binding is lost (the relay answered `binding_unknown`, the APNs token
 * changed, a restore or reinstall) stays out until the app registers again
 * with a fresh binding. The app does that on its next registration, but
 * registers only when it comes to the foreground; a phone that only ever
 * shows the lock screen never does. The app renews its relay opt-in on any
 * silent push, so the nudge wakes it in the background and it rebinds from
 * there.
 *
 * Who. A device with an APNs token, a push key (an app that knows the relay),
 * its Live Activity consent, and a lost binding (`relayBoundAt` null, state
 * `none` or `rebind_needed`), seen within {@link RECENT_SEEN_MS}, on an
 * account whose APNs channel is on and that is not pending deletion. A
 * device without the Live Activity consent is left alone: the person never
 * asked for what the binding would bring back.
 *
 * A bound device is never selected, so the nudge stops by itself once the
 * app rebinds. A `conflict` is the relay's own challenge to settle, and reads
 * `rebind_needed` after 30 minutes. `clientManaged` keeps the medication reminder off
 * APNs and says nothing about a silent push that carries no reminder, so it
 * plays no part here, as for every other silent wake.
 *
 * When. Only on a server with its own APNs key (the relay cannot carry a push
 * to a device it holds no binding for), a relay registration that routes, and
 * the operator's Live Activity switch on: with the switch off the binding
 * carries nothing a nudge would bring back. At most one nudge per device in
 * {@link NUDGE_INTERVAL_MS}, read from the silent push ledger
 * (`push_wakes`, kind {@link NUDGE_KIND}), which is written before the send
 * so a refused or failed push counts too. Every send leaves a
 * `push_attempts` row with the same event type. A refusal deletes nothing
 * here: only the sealed send and the relay drop a device Apple calls gone.
 *
 * What. `apns-push-type: background`, `apns-priority: 5`, no alert, sound or
 * badge, and one custom key: {@link NUDGE_PAYLOAD}. It carries no content, so
 * it goes in the clear, unlike the sealed wakes (`wakes.ts`): there is nothing
 * to seal, and an app that cannot open its envelopes is one of the cases it
 * exists for.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { sendApnsRawPush } from "@/lib/notifications/senders/apns";
import { recordPushAttempt } from "@/lib/notifications/senders/push-attempt-record";
import {
  LA_REBIND_DEVICE_WHERE,
  laRebindWanted,
} from "@/lib/push-relay/live-activity-eligibility";
import { relayRoutes } from "@/lib/push-relay/relay-state";
import { loadPushContext } from "@/lib/push-relay/route-device";

/** The event type in `push_attempts` and the kind in `push_wakes`. */
export const NUDGE_KIND = "RELAY_REBIND_NUDGE";
/** The whole APNs body of a nudge. */
export const NUDGE_PAYLOAD = {
  aps: { "content-available": 1 },
  hl: "rebind",
} as const;

const HOUR_MS = 3600_000;
/** One nudge per device in this window. */
export const NUDGE_INTERVAL_MS = 24 * HOUR_MS;
/** A device whose app was not seen for longer is left alone. */
export const RECENT_SEEN_MS = 30 * 24 * HOUR_MS;
/** A nudge Apple has not delivered within an hour is dropped. */
const NUDGE_LIFETIME_S = 3600;
/** Devices nudged per pass, most recently seen first. */
export const NUDGE_BATCH = 100;
/**
 * Nudges in flight at once. Each send is bounded by the APNs provider
 * timeout (`apns.ts`), so a pass takes at most `NUDGE_BATCH / NUDGE_PARALLEL`
 * of those, and it runs inside the five-minute Live Activity job.
 */
export const NUDGE_PARALLEL = 10;
/** Send outcomes that say APNs itself is unreachable, not the device. */
const APNS_UNREACHABLE = new Set(["apns_timeout", "apns_network_error"]);

export interface RebindNudgeFacts {
  candidates: number;
  sent: number;
  failed: number;
}

/** The devices due a nudge at `now` (see the module doc). */
export function nudgeWhere(now: Date): Prisma.DeviceWhereInput {
  return {
    ...LA_REBIND_DEVICE_WHERE,
    apnsToken: { not: null },
    apnsEnvironment: { in: ["sandbox", "production"] },
    pushKeyPublic: { not: null },
    lastSeen: { gte: new Date(now.getTime() - RECENT_SEEN_MS) },
    user: {
      deletionRequestedAt: null,
      notificationChannels: { some: { type: "APNS", enabled: true } },
    },
    pushWakes: {
      none: {
        kind: NUDGE_KIND,
        createdAt: { gt: new Date(now.getTime() - NUDGE_INTERVAL_MS) },
      },
    },
  };
}

/** Nudge every device due one (see the module doc). */
export async function runRelayRebindNudge(
  now: Date = new Date(),
): Promise<RebindNudgeFacts> {
  const facts: RebindNudgeFacts = { candidates: 0, sent: 0, failed: 0 };
  if (!laRebindWanted()) return facts;
  const ctx = await loadPushContext();
  if (!ctx.apnsConfigured || !relayRoutes(ctx.registration)) return facts;
  const devices = await prisma.device.findMany({
    where: nudgeWhere(now),
    select: {
      id: true,
      userId: true,
      apnsToken: true,
      apnsEnvironment: true,
    },
    orderBy: { lastSeen: "desc" },
    take: NUDGE_BATCH,
  });
  facts.candidates = devices.length;
  for (let i = 0; i < devices.length; i += NUDGE_PARALLEL) {
    const results = await Promise.all(
      devices.slice(i, i + NUDGE_PARALLEL).map((device) => nudge(device, now)),
    );
    for (const result of results) {
      if (result.ok) facts.sent += 1;
      // A token Apple calls gone is dropped by the next sealed push to the
      // device (`route-device.ts`), the one place that deletes on it; until
      // then this refusal repeats at most once a day.
      else facts.failed += 1;
    }
    // APNs unreachable for a whole group: the rest wait for the next pass
    // rather than holding the Live Activity job up. They carry no ledger
    // row yet, so nothing of their daily nudge is spent.
    if (results.every((r) => !r.ok && APNS_UNREACHABLE.has(r.reason ?? ""))) {
      break;
    }
  }
  return facts;
}

async function nudge(
  device: {
    id: string;
    userId: string;
    apnsToken: string | null;
    apnsEnvironment: string | null;
  },
  now: Date,
) {
  // Recorded first: whatever Apple answers, the next nudge waits a day.
  await prisma.pushWake.create({
    data: { deviceId: device.id, kind: NUDGE_KIND, createdAt: now },
  });
  const result = await sendApnsRawPush({
    deviceToken: device.apnsToken as string,
    environment:
      device.apnsEnvironment === "production" ? "production" : "sandbox",
    pushType: "background",
    priority: 5,
    payload: { ...NUDGE_PAYLOAD },
    collapseId: "relay-rebind",
    expiry: Math.floor(now.getTime() / 1000) + NUDGE_LIFETIME_S,
  });
  recordPushAttempt({
    userId: device.userId,
    channel: "APNS",
    eventType: NUDGE_KIND,
    result: result.ok ? "ok" : "error",
    reason: result.ok ? null : (result.reason ?? "apns_send_failed"),
  });
  return result;
}
