/**
 * When a relay push needs a binding the relay holds as `active`, and whether
 * the server knows that it does.
 *
 * The relay holds a new binding as `provisional` and makes it `active` once
 * Apple accepted a push for it (`spec/protocol.md`, "Provisional"). It
 * refuses every Live Activity push of a provisional binding with
 * `403 activity_refused` (push check 4), the same answer it gives a statement
 * or key that does not hold. Alerts and silent pushes pass on a provisional
 * binding, and their acceptance is what makes it active.
 *
 * So the one rule: a Live Activity push (start, update, end) needs a binding
 * proven active ({@link bindingProvenActive}); until it is, the server sends
 * the device the activating silent push over the relay
 * (`activateRelayBinding`, `medication-pushes.ts`) instead of a push the
 * relay would refuse, and reads a refusal as "not active yet", never as a
 * verdict on the token or statement (`live-activity-settle.ts`).
 *
 * Which way the device's ordinary pushes take plays no part. On a server with
 * its own APNs key those go over the key and never activate the binding, so
 * the activation always goes over the relay.
 *
 * The same holds for everything else the relay keeps per binding: the
 * device's Live Activity consent lives and dies with the binding
 * (`spec/protocol.md`, "Live Activity consent"), and the relay drops a
 * provisional binding after two days. So the consent counts only when the
 * relay took it since this server last bound the device
 * (`laConsentsHeld`, `live-activity-eligibility.ts`), never because the
 * device gave it once.
 */
import { prisma } from "@/lib/db";

/**
 * Whether the relay is known to hold the device's binding as active: it
 * accepted a push for the device since this server last bound it. A re-bind
 * starts the proof anew, whatever state the relay answered, so one more
 * activating push follows; that costs one silent push and never leaves a
 * provisional binding taken for an active one.
 */
export async function bindingProvenActive(deviceId: string): Promise<boolean> {
  return (await bindingsProvenActive([deviceId])).has(deviceId);
}

/**
 * {@link bindingProvenActive} for many devices in two reads: the ids of
 * those whose binding is proven active.
 */
export async function bindingsProvenActive(
  deviceIds: readonly string[],
): Promise<Set<string>> {
  const proven = new Set<string>();
  if (deviceIds.length === 0) return proven;
  const devices = await prisma.device.findMany({
    where: { id: { in: [...deviceIds] }, relayBoundAt: { not: null } },
    select: { id: true, relayBoundAt: true },
  });
  if (devices.length === 0) return proven;
  const latest = await prisma.pushRelayDelivery.groupBy({
    by: ["deviceId"],
    where: {
      deviceId: { in: devices.map((d) => d.id) },
      status: "accepted",
    },
    _max: { acceptedAt: true },
  });
  const acceptedAt = new Map(
    latest.map((r) => [r.deviceId, r._max.acceptedAt]),
  );
  for (const d of devices) {
    const at = acceptedAt.get(d.id);
    if (at && d.relayBoundAt && at >= d.relayBoundAt) proven.add(d.id);
  }
  return proven;
}
