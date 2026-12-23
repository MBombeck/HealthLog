/**
 * Channel state mutations for the notification dispatcher (v1.4.15).
 *
 * Centralised so the dispatcher can call ONE function per outcome —
 * making the "auto-disable on hard reject" + "exponential backoff on
 * soft reject" rules unit-testable and audit-loggable in one place.
 */
import { createHmac } from "node:crypto";

import { deriveSubkey } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { getEvent } from "@/lib/logging/context";
import { APNS_DEVICE_UNROUTED } from "@/lib/notifications/apns-idle-reasons";
import {
  NO_RECIPIENT_COOLDOWN_MS,
  nextRetryAt,
  shouldAutoDisableAfterTransient,
  type SendOutcome,
} from "@/lib/notifications/retry-policy";
import { claimNotificationEvent } from "@/lib/notifications/reminder-dedup";
import type { ChannelType } from "@/lib/notifications/types";

interface ChannelRef {
  id: string;
  userId: string;
  type: ChannelType;
  /** The event a dispatch sends; absent where no event is behind the write. */
  eventType?: string;
  /**
   * Names the notice itself, the same for each attempt at it. It may hold the
   * notice's text; only a keyed hash of it is stored.
   */
  noticeKey?: string;
}

/** Attempts at one notice within this time are one failure of the channel. */
const SAME_NOTICE_MS = 20 * 60 * 60_000;

const NOTICE_SUBKEY_INFO = "healthlog:channel-failure-notice:v1";

/**
 * Whether this notice already failed on this channel. A producer that gives
 * its claim back tries again at every tick, and those repeats say nothing new
 * about the channel: counted, one due check-up reached the limit on the
 * second day and took the medication reminders down with it.
 */
async function failedBefore(channel: ChannelRef, now: Date): Promise<boolean> {
  if (!channel.noticeKey) return false;
  // Keyed, because the text can name a visit's place or a treatment, which
  // the database holds encrypted. A new key costs one more counted failure.
  const notice = createHmac("sha256", deriveSubkey(NOTICE_SUBKEY_INFO))
    .update(channel.noticeKey)
    .digest("hex");
  return !(await claimNotificationEvent(prisma, {
    recordUserId: channel.userId,
    eventType: "CHANNEL_FAILURE",
    dedupKey: `${channel.id}:${notice}`,
    since: new Date(now.getTime() - SAME_NOTICE_MS),
    at: now,
  }));
}

/**
 * The job and backup alerts to admins: their producers try again every hour
 * until a channel took them.
 */
const isToldAgain = (eventType: string | undefined): boolean =>
  eventType === "SYSTEM_ALERT" || eventType === "BACKUP_HEALTH";

/**
 * What a channel that works again, or is switched on again, forgets. Every
 * writer that sets `enabled: true` by hand spreads it: a counter left at five
 * would switch the channel off again at the first failure.
 */
export const CLEARED_CHANNEL_FAILURES = {
  disabledReason: null,
  consecutiveFailures: 0,
  nextRetryAt: null,
  lastFailureReason: null,
} as const;

/**
 * Record a successful send. Resets the failure counter and clears any
 * pending retry-cooldown so the next dispatch goes out immediately.
 */
export async function recordChannelSuccess(channel: ChannelRef): Promise<void> {
  await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: {
      lastSuccessAt: new Date(),
      ...CLEARED_CHANNEL_FAILURES,
    },
  });
}

/**
 * Record a hard reject — the upstream told us this channel is dead.
 * Disables the channel, captures the reason for the Settings UI, and
 * writes an audit-log entry so the user can trace WHY their phone
 * stopped getting reminders.
 */
export async function recordChannelHardReject(
  channel: ChannelRef,
  outcome: Pick<SendOutcome, "reason" | "message" | "statusCode">,
): Promise<void> {
  const reason = outcome.reason ?? "hard_reject";
  await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: {
      enabled: false,
      disabledReason: reason,
      lastFailureAt: new Date(),
      lastFailureReason: reason,
      // Counter is preserved so the UI can show "5 in a row before we
      // gave up", but bump it so /api/notifications/status shows the
      // hard-reject as a final failure event.
      consecutiveFailures: { increment: 1 },
      nextRetryAt: null,
    },
  });
  await auditLog("notification.channel.auto_disabled", {
    userId: channel.userId,
    details: {
      channelType: channel.type,
      channelId: channel.id,
      reason,
      statusCode: outcome.statusCode ?? null,
      kind: "hard_reject",
    },
  });
}

/**
 * Record a transient failure. Increments the counter, schedules the
 * next retry per the backoff schedule, and — once the counter crosses
 * MAX_CONSECUTIVE_FAILURES — auto-disables the channel with reason
 * `give_up_after_5_failures` and writes an audit entry.
 */
export async function recordChannelTransientFailure(
  channel: ChannelRef,
  outcome: Pick<
    SendOutcome,
    "reason" | "message" | "statusCode" | "relayTransport" | "serviceOutage"
  >,
  now: Date = new Date(),
): Promise<{ autoDisabled: boolean; nextRetryAt: Date | null }> {
  // A push relay failure is never the channel's: the relay outbox retries the
  // push within its deadline, and five relay outages in a row must not turn
  // a person's iPhone notifications off. The reason is kept for the status
  // screen; the counter, the backoff and the auto-disable stay untouched.
  // The same goes for a notice that is told again every hour, and for each
  // further attempt at any other: the repeats alone would turn one night's
  // outage into a channel switched off for good.
  if (
    outcome.relayTransport ||
    isToldAgain(channel.eventType) ||
    (await failedBefore(channel, now))
  ) {
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: {
        lastFailureAt: now,
        lastFailureReason:
          outcome.reason ??
          (outcome.relayTransport ? "relay_transport" : "transient_failure"),
      },
    });
    return { autoDisabled: false, nextRetryAt: null };
  }
  // An outage of the push service is not the channel's either. It rests for
  // the first step of the backoff only: nothing retries a Web Push, so every
  // minute of rest after the service is back is a notification lost.
  if (outcome.serviceOutage) {
    const retryAt = nextRetryAt(1, now);
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: {
        lastFailureAt: now,
        lastFailureReason: outcome.reason ?? "service_outage",
        nextRetryAt: retryAt,
      },
    });
    return { autoDisabled: false, nextRetryAt: retryAt };
  }
  // Re-read current counter inside an atomic update to avoid races
  // when multiple dispatch attempts collide.
  const updated = await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: {
      consecutiveFailures: { increment: 1 },
      lastFailureAt: now,
      lastFailureReason: outcome.reason ?? "transient_failure",
    },
    select: { consecutiveFailures: true },
  });
  const failureCount = updated.consecutiveFailures;

  if (shouldAutoDisableAfterTransient(failureCount)) {
    await prisma.notificationChannel.update({
      where: { id: channel.id },
      data: {
        enabled: false,
        disabledReason: "give_up_after_5_failures",
        nextRetryAt: null,
      },
    });
    await auditLog("notification.channel.auto_disabled", {
      userId: channel.userId,
      details: {
        channelType: channel.type,
        channelId: channel.id,
        reason: "give_up_after_5_failures",
        consecutiveFailures: failureCount,
        kind: "transient_give_up",
        lastError: outcome.reason ?? null,
        statusCode: outcome.statusCode ?? null,
      },
    });
    return { autoDisabled: true, nextRetryAt: null };
  }

  const retryAt = nextRetryAt(failureCount, now);
  await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: { nextRetryAt: retryAt },
  });
  return { autoDisabled: false, nextRetryAt: retryAt };
}

/**
 * Record a send that had nobody to go to. Not a failure: the counter stays
 * where it is. The reason is kept, so the status screen says why nothing
 * arrives, and the channel rests for `NO_RECIPIENT_COOLDOWN_MS`.
 */
export async function recordChannelNoRecipient(
  channel: ChannelRef,
  reason: string,
  now: Date = new Date(),
): Promise<void> {
  getEvent()?.addMeta(
    `notification_skip_${channel.type.toLowerCase()}_no_recipient`,
    reason,
  );
  await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: {
      lastFailureAt: now,
      lastFailureReason: reason,
      nextRetryAt: new Date(now.getTime() + NO_RECIPIENT_COOLDOWN_MS),
    },
  });
}

/**
 * The reasons an APNs channel rests for want of a device it can reach: no
 * iPhone paired, or its sealed devices without a route.
 */
const APNS_WAITING_FOR_DEVICE = ["apns_no_devices", APNS_DEVICE_UNROUTED];

/**
 * A device registering with its APNs token ends a rest that was waiting for
 * one: an iPhone paired, or one that comes back to bind to the relay again.
 * (`POST /api/devices` calls this before it forwards the binding; a device
 * that then does not bind rests the channel again at the next alert.)
 */
export async function endApnsNoDeviceRest(
  db: Pick<Prisma.TransactionClient, "notificationChannel">,
  userId: string,
): Promise<void> {
  await db.notificationChannel.updateMany({
    where: {
      userId,
      type: "APNS",
      lastFailureReason: { in: APNS_WAITING_FOR_DEVICE },
    },
    data: { nextRetryAt: null, lastFailureReason: null },
  });
}

/**
 * Re-enable a channel that was previously auto-disabled. Clears the
 * disabled-reason + counter and the cooldown so the next dispatch
 * fires immediately. Audit-logs the manual override.
 */
export async function reEnableChannel(channel: ChannelRef): Promise<void> {
  await prisma.notificationChannel.update({
    where: { id: channel.id },
    data: {
      enabled: true,
      ...CLEARED_CHANNEL_FAILURES,
    },
  });
  await auditLog("notification.channel.re_enabled", {
    userId: channel.userId,
    details: {
      channelType: channel.type,
      channelId: channel.id,
    },
  });
}

/**
 * Should the dispatcher attempt a send right now? Honours the cooldown
 * window written by the backoff scheduler — if `nextRetryAt` is in the
 * future, the channel is in "sending paused" mode and should be
 * skipped to avoid hammering a flapping upstream.
 */
export function isChannelInCooldown(
  channel: { nextRetryAt: Date | null },
  now: Date = new Date(),
): boolean {
  return channel.nextRetryAt !== null && channel.nextRetryAt > now;
}
