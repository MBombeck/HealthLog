/**
 * Reminder dedup anchor — "this slot already went out today".
 *
 * The medication-reminder tick runs every 15 minutes and re-derives the
 * same overdue slot on every pass, so it needs a durable record of what it
 * already sent. That record used to be the Telegram message ledger, which
 * only exists when a Telegram send succeeded: a user on email, APNs or
 * ntfy had no row, so the tick re-sent the same overdue notice on every
 * pass for the rest of the local day.
 *
 * The anchor now lives in `notification_events`, a record-scoped event ledger
 * rather than a channel delivery record. Three properties matter and all are
 * deliberate:
 *
 *  - **Written per dispatched slot, not per successful send.** Anchoring
 *    on a delivered push would re-open the flood the moment a channel
 *    starts failing, which is the original defect wearing a new key.
 *  - **Written before the dispatch.** A crash mid-dispatch burns the slot
 *    for that phase rather than risking a repeat; the next phase still
 *    escalates, and the next local day starts clean.
 *  - **Claimed atomically.** A transaction-scoped advisory lock serializes
 *    same-key workers through the window check and append, while provider
 *    egress remains outside that short transaction.
 *
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { logCaught } from "@/lib/logging/signal";

/**
 * How far back the anchor lookup reads. The key already carries the local
 * date, so anything older than this cannot match; the bound exists to keep
 * the read on the record/event/key index. Two days covers every timezone
 * offset plus a DST shift.
 */
export const REMINDER_DEDUP_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/**
 * Event type for state-scoped admin configuration notices ("offline geo is
 * not configured" and its future siblings). These anchors are not windowed:
 * they hold for as long as the configuration state itself holds — days or
 * years — and are released explicitly when the state exits, so the notice
 * can fire again on re-entry and never in between. The retention prune in
 * `cleanup-handlers.ts` excludes this event type for exactly that reason; a
 * horizon delete would re-open the once-per-state notice every 90 days
 * (issue #851 wearing a new clock).
 */
export const CONFIG_NOTICE_EVENT_TYPE = "ADMIN_CONFIG_NOTICE";

/**
 * Dedup key for one medication dose slot in one phase on one local day.
 *
 * `scheduleId` and the slot's real `HH:mm` are BOTH in the key. Dropping
 * either one silently merges slots that must stay separate: two legacy
 * single-window schedules on the same medication share the empty
 * first-class time-of-day, and two schedules can name the same time with
 * different doses. Over-suppression is the failure mode this whole change
 * risks introducing, so the key stays at least as fine as the ledger it
 * replaces.
 *
 * `snoozedAt` is the instant of the snooze that answered this slot's
 * reminder, when one did. "Remind me later" asks for the reminder again, so
 * each snooze opens a claim of its own: the phase the dose is in then goes
 * out once more, and once only. Null leaves the key unchanged.
 *
 * `repeats` tells the reminder of a dose open since days from today's own of
 * the same time: with one key, the dose due tonight stayed silent when the old
 * one had just been skipped.
 */
export function medicationReminderDedupKey(input: {
  medicationId: string;
  scheduleId: string;
  slotTime: string;
  phase: string;
  localDate: string;
  snoozedAt?: Date | null;
  /** The dose an open one of a plan counted from the last is, when repeated. */
  repeats?: Date | null;
}): string {
  return [
    "med",
    input.medicationId,
    input.scheduleId,
    input.slotTime,
    input.phase,
    input.localDate,
    ...(input.snoozedAt ? [`snooze-${input.snoozedAt.getTime()}`] : []),
    ...(input.repeats ? [`open-${input.repeats.getTime()}`] : []),
  ].join(":");
}

/**
 * Atomically claim a record-scoped notification event within one rolling
 * window. A `true` result is the sole permission to continue to provider
 * egress; `false` means another worker already claimed it or the database
 * could not establish the claim. The advisory lock, lookup, and append stay
 * inside the short transaction. Callers always perform delivery afterward.
 */
export async function claimNotificationEvent(
  prisma: PrismaClient,
  input: {
    recordUserId: string;
    eventType: string;
    dedupKey: string;
    since: Date;
    /**
     * The instant the claim is recorded at; the database's clock when
     * omitted. A pass that judges against an injected `now` passes it, so
     * its `since` and the claim read the same clock.
     */
    at?: Date;
  },
): Promise<boolean> {
  try {
    return await prisma.$transaction(async (tx) => {
      const lockKey = [
        "notification-event",
        input.recordUserId,
        input.eventType,
        input.dedupKey,
      ].join(":");
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))
      `;

      const existing = await tx.notificationEvent.findFirst({
        where: {
          recordUserId: input.recordUserId,
          eventType: input.eventType,
          dedupKey: input.dedupKey,
          createdAt: { gte: input.since },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (existing) return false;

      await tx.notificationEvent.create({
        data: {
          recordUserId: input.recordUserId,
          eventType: input.eventType,
          dedupKey: input.dedupKey,
          ...(input.at ? { createdAt: input.at } : {}),
        },
      });
      return true;
    });
  } catch (err) {
    // Fail closed: a worker that cannot durably claim the event must not
    // contact a provider. A later tick may retry after the transaction rolls
    // back, so an outage delays rather than duplicates a notification.
    // Its own line: an action named here would rename the request's.
    logCaught("notification.claim.failed", err, {
      eventType: input.eventType,
    });
    return false;
  }
}

/**
 * Release the claims on one event. The counterpart to
 * `claimNotificationEvent`, for two callers:
 *
 *  - A notice that did not go out (`wentUndelivered`) gives back its own
 *    claim, scoped by `recordUserId`, so the next occasion tells it.
 *  - A state-scoped anchor whose condition stopped holding is released for
 *    every record user at once: the state is host-wide, so its exit frees the
 *    anchor for every admin and the next entry sends a fresh notice.
 *
 * Never throws. A failed release leaves the anchors standing, which
 * suppresses a future notice rather than duplicating one — the safe side of
 * this particular trade, and the next state exit retries it.
 */
export async function releaseNotificationEvent(
  prisma: PrismaClient,
  input: {
    recordUserId?: string;
    eventType: string;
    dedupKey: string;
  },
): Promise<void> {
  try {
    await prisma.notificationEvent.deleteMany({
      where: {
        ...(input.recordUserId ? { recordUserId: input.recordUserId } : {}),
        eventType: input.eventType,
        dedupKey: input.dedupKey,
      },
    });
  } catch {
    // Swallowed by design; see above.
  }
}
