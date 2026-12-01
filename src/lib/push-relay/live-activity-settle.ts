/**
 * What the relay's final answer to a Live Activity start or update leaves
 * on this server (`relay-send.ts` calls it once per push, when the push is
 * final).
 *
 * A start or update counts as done only once the relay answered `accepted`,
 * which it does once Apple took the push:
 *
 * - a start: its outbox row keeps the dose it was for (`medicationId`,
 *   `slotInstant`), so no later pass starts that dose twice
 *   ({@link doseStartHeld}). The device row names the last start
 *   (`laStartedMedicationId`, `laStartedSlot`, `laStartRef`); `accepted`
 *   sets `laStartedAt`, and only then does `push.device.liveActivityStarted`
 *   name the dose. A start that failed for good (refused, or dropped at its
 *   deadline) clears the device's dose again, and its row no longer holds
 *   it, so a later pass starts it anew. A start refused on an active
 *   binding, or reported gone, also retires the push-to-start token it used
 *   ({@link retireStartToken}).
 * - an update: `accepted` stores its content state as the Activity's
 *   `lastRelayState`; a failed one leaves the state that is really showing,
 *   so the next pass sends the change again.
 *
 * Every write is keyed on the push itself (the start's ref, the update's
 * Activity token), so a late answer to an older push never overwrites a
 * newer one.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { textEquals } from "@/lib/db-like";
import { activitySlotWindow } from "@/lib/push-relay/activity-slot";
import { forgetGoneRegistrations } from "@/lib/notifications/gone-registrations";
import { recordPushAttempt } from "@/lib/notifications/senders/push-attempt-record";

export const LA_START_EVENT = "LIVE_ACTIVITY_START";
export const LA_UPDATE_EVENT = "LIVE_ACTIVITY_UPDATE";
const LA_END_EVENT = "LIVE_ACTIVITY_END";

/** The `push_attempts` reason of an update or end whose statement the relay refused. */
export const LA_STATEMENT_REFUSED_REASON = "live_activity_statement_refused";

/**
 * How long a start or update the relay refused waits before the pass tries
 * that kind again for the device: a refusal rarely clears within minutes,
 * and the relay limits updates to 12 an hour per Activity.
 */
export const LA_REFUSED_COOLDOWN_MS = 30 * 60_000;

export interface SettledPush {
  deviceId: string;
  ref: string;
  eventType: string;
  /** The outbox item before it was cleared: carries the activity token and state. */
  item: unknown;
}

function activityOf(item: unknown): {
  token: string | null;
  state: Record<string, unknown> | null;
} {
  const activity = (item as { activity?: Record<string, unknown> } | null)
    ?.activity;
  const token = typeof activity?.token === "string" ? activity.token : null;
  const state =
    activity?.state && typeof activity.state === "object"
      ? (activity.state as Record<string, unknown>)
      : null;
  return { token, state };
}

/** Apply the final answer to one Live Activity start or update. */
export async function settleLiveActivityPush(
  push: SettledPush,
  status: "accepted" | "dropped" | "failed",
  now: Date = new Date(),
  reason: string | null = null,
): Promise<void> {
  // A refusal retires something only once the binding is known to be
  // active: the relay refuses every Live Activity push of a provisional
  // binding with the same `activity_refused` ({@link bindingProvenActive}).
  const refusedForGood =
    status === "failed" &&
    reason === "activity_refused" &&
    (await bindingProvenActive(push.deviceId));
  if (refusedForGood) {
    await dropRefusedStatement(push);
  }
  if (
    push.eventType === LA_START_EVENT &&
    status === "failed" &&
    (refusedForGood || reason === "activity_gone")
  ) {
    await retireStartToken(push, reason ?? "activity_refused");
  }
  if (push.eventType === LA_START_EVENT) {
    await prisma.device.updateMany({
      where: { id: push.deviceId, laStartRef: push.ref },
      data:
        status === "accepted"
          ? { laStartedAt: now }
          : {
              laStartedMedicationId: null,
              laStartedSlot: null,
              laStartedAt: null,
              laStartRef: null,
            },
    });
    return;
  }
  if (push.eventType !== LA_UPDATE_EVENT || status !== "accepted") return;
  const { token, state } = activityOf(push.item);
  if (!token || !state) return;
  await prisma.liveActivityToken.updateMany({
    where: {
      deviceId: push.deviceId,
      // The outbox carries the token in lower case; the row keeps the
      // app's spelling.
      pushToken: textEquals(token),
    },
    data: { lastRelayState: { ...state } as Prisma.InputJsonObject },
  });
}

/**
 * Whether the relay is known to hold the device's binding as active: Apple
 * accepted a push for the device since this server last bound it. The relay
 * holds a new binding as `provisional` until Apple accepts its first push,
 * and refuses every Live Activity push of a provisional binding with the
 * same `403 activity_refused` it gives a statement or key that does not hold
 * (`spec/protocol.md`, push check 4). The answer cannot tell the two apart,
 * so a refusal before that first accepted push only waits out the cool-down
 * ({@link refusedRecently}); it says nothing about the token or statement,
 * which belong to a device that has just been set up.
 */
async function bindingProvenActive(deviceId: string): Promise<boolean> {
  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: { relayBoundAt: true },
  });
  if (!device?.relayBoundAt) return false;
  const accepted = await prisma.pushRelayDelivery.findFirst({
    where: {
      deviceId,
      status: "accepted",
      acceptedAt: { gte: device.relayBoundAt },
    },
    select: { id: true },
  });
  return accepted !== null;
}

/** The `push_attempts` reason of a push-to-start token the relay or Apple will not take any more. */
export const LA_START_RETIRED_REASON = "live_activity_start_retired";

/**
 * A start the relay refused (`activity_refused` on a binding known to be
 * active, {@link bindingProvenActive}: its statement or key does not hold
 * for the binding) or that Apple reported gone (`activity_gone`:
 * the push-to-start token belongs to an install that no longer exists)
 * retires the device's push-to-start token and its statement. Without this,
 * a row left behind by a reinstall that also got a new APNs token went on
 * starting an Activity for every dose through a token nothing answers, and
 * the cool-down only spaced the attempts out.
 *
 * Why not retire the old row by matching it to the new install: nothing the
 * server holds names one physical device across a reinstall. The install id
 * (`Device.token`), the APNs token, the push-to-start token, the binding key
 * and the refresh-token family are all new after it, and one account
 * routinely has two live devices of the same platform and model (an iPhone
 * and an iPad, or two phones). A rule on any of them would sooner or later
 * silence a device someone is using. What does name a dead install is the
 * answer to a push sent to it, so that is what retires it: here for the
 * start, `dropRefusedStatement` for an update or end, and Apple's
 * `410 unregistered` for the whole row (`releaseUnregistered`).
 *
 * Keyed on the token the start carried, so a newer token the app registered
 * meanwhile stays. A live app sends its push-to-start token again with its
 * next registration.
 */
async function retireStartToken(
  push: SettledPush,
  reason: string,
): Promise<void> {
  const { token } = activityOf(push.item);
  if (!token) return;
  const where = { id: push.deviceId, laStartToken: textEquals(token) };
  if (reason === "activity_gone") {
    // Apple's verdict on the token: through the breaker, which holds every
    // such retirement once a wrong topic makes all tokens look gone.
    const holder = await prisma.device.findFirst({
      where,
      select: { id: true },
    });
    if (!holder) return;
    if (!(await forgetGoneRegistrations("laStartToken", [holder.id]))) return;
  } else {
    const retired = await prisma.device.updateMany({
      where,
      data: {
        laStartToken: null,
        laStartStatement: Prisma.DbNull,
        laStartSignature: null,
      },
    });
    if (retired.count === 0) return;
  }
  const device = await prisma.device.findUnique({
    where: { id: push.deviceId },
    select: { userId: true },
  });
  if (!device) return;
  recordPushAttempt({
    userId: device.userId,
    channel: "APNS",
    eventType: push.eventType,
    result: "error",
    reason: `${LA_START_RETIRED_REASON}:${reason}`,
  });
}

/**
 * The relay refused an update or end of an Activity (`403 activity_refused`):
 * the statement it carried does not verify for this binding (a key the relay
 * does not hold, a statement signed for another instance). Only called once
 * the binding is known to be active ({@link bindingProvenActive}). Sending the same statement again cannot change that, so it is
 * dropped from the Activity: no later pass sends an update or end with it,
 * and the next registration that brings a fresh statement makes the Activity
 * reachable again. The refusal is recorded once in `push_attempts` with its
 * reason, so the device's diagnostic names it.
 */
async function dropRefusedStatement(push: SettledPush): Promise<void> {
  if (push.eventType !== LA_UPDATE_EVENT && push.eventType !== LA_END_EVENT) {
    return;
  }
  const { token } = activityOf(push.item);
  if (!token) return;
  const dropped = await prisma.liveActivityToken.updateMany({
    where: {
      deviceId: push.deviceId,
      pushToken: textEquals(token),
      activitySignature: { not: null },
    },
    data: { activityStatement: Prisma.DbNull, activitySignature: null },
  });
  if (dropped.count === 0) return;
  const device = await prisma.device.findUnique({
    where: { id: push.deviceId },
    select: { userId: true },
  });
  if (!device) return;
  recordPushAttempt({
    userId: device.userId,
    channel: "APNS",
    eventType: push.eventType,
    result: "error",
    reason: LA_STATEMENT_REFUSED_REASON,
  });
}

/**
 * Whether the relay refused the device's last push of `eventType` within the
 * cool-down: the pass leaves that kind alone for the device until it passed.
 */
export async function refusedRecently(
  deviceId: string,
  eventType: string,
  now: Date,
): Promise<boolean> {
  const last = await prisma.pushRelayDelivery.findFirst({
    where: {
      deviceId,
      eventType,
      createdAt: { gte: new Date(now.getTime() - LA_REFUSED_COOLDOWN_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: { status: true },
  });
  return last?.status === "failed" || last?.status === "dropped";
}

/**
 * Whether the device has a start for this dose in flight or accepted: the
 * server's own record of what it started, on each start's outbox row
 * (`medicationId`, `slotInstant`). It holds the dose before the device
 * reports the Activity, and whatever the device row says about its last
 * start, which a start for another dose replaces. A start that failed for
 * good holds nothing; the cool-down decides when it is tried again.
 */
export async function doseStartHeld(
  deviceId: string,
  medicationId: string,
  slot: Date,
): Promise<boolean> {
  const row = await prisma.pushRelayDelivery.findFirst({
    where: {
      deviceId,
      eventType: LA_START_EVENT,
      medicationId,
      slotInstant: activitySlotWindow(slot),
      status: { in: ["pending", "accepted"] },
    },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Let the doses that were answered and are open again start anew on the
 * owner's devices: a take or skip ended their Activity (the app ends its
 * own, the intake flush the others'), and an undo, a delete or a move put
 * the dose back in its window. Without this the start row of the ended
 * Activity held the dose for good ({@link doseStartHeld}), and the device's
 * last start kept every other start back while the dose was due
 * (`unreportedRelayStart`), so a dose undone within its window never showed
 * on the lock screen again. An Activity of the dose that is still
 * registered keeps the pass from starting a second one beside it.
 */
export async function releaseReopenedDoseStarts(
  userId: string,
  doses: ReadonlyArray<{ medicationId: string; slotInstant: Date }>,
): Promise<void> {
  for (const dose of doses) {
    const slotInstant = activitySlotWindow(dose.slotInstant);
    await releaseDoseStarts({ device: { userId } }, dose);
    await prisma.device.updateMany({
      where: {
        userId,
        laStartRef: { not: null },
        laStartedMedicationId: dose.medicationId,
        laStartedSlot: slotInstant,
      },
      data: { laStartRef: null },
    });
  }
}

/**
 * Let the starts of one dose go: their rows no longer hold it
 * ({@link doseStartHeld}), so a later pass may start it again. `where`
 * scopes the rows (one device, or the owner's devices).
 */
export async function releaseDoseStarts(
  where: Prisma.PushRelayDeliveryWhereInput,
  dose: { medicationId: string; slotInstant: Date },
): Promise<void> {
  await prisma.pushRelayDelivery.updateMany({
    where: {
      ...where,
      eventType: LA_START_EVENT,
      medicationId: dose.medicationId,
      slotInstant: activitySlotWindow(dose.slotInstant),
    },
    data: { medicationId: null, slotInstant: null },
  });
}

/** The Activity tokens an update is still in flight for, lower case. */
export async function updatesInFlight(deviceId: string): Promise<Set<string>> {
  const rows = await prisma.pushRelayDelivery.findMany({
    where: { deviceId, eventType: LA_UPDATE_EVENT, status: "pending" },
    select: { item: true },
  });
  return new Set(
    rows.flatMap((r) => {
      const { token } = activityOf(r.item);
      return token ? [token.toLowerCase()] : [];
    }),
  );
}
