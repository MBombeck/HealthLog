import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import type { NotificationPayload } from "@/lib/notifications/types";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * v1.4.49 — fire-and-forget push-attempt ledger write.
 *
 * Every sender (APNS, WEB_PUSH, TELEGRAM, NTFY) calls this helper
 * once per dispatch so the admin diagnostic endpoint
 * (`/api/admin/notifications/diagnostic`) can surface the trailing
 * 20 attempts per user without DB shell access.
 *
 * Contract:
 *   * NEVER throws. A DB hiccup on the insert must not break the
 *     actual push delivery, so we swallow the error and emit a
 *     wide-event warning the operator can correlate with the
 *     primary sender's outcome.
 *   * Single insert per call. No retry, no batching — a missing row
 *     is a strictly worse outcome than a duplicate one, but we
 *     accept it rather than amplify a DB blip into a retry storm.
 *   * Synchronous return is `void`. Callers must use
 *     `void recordPushAttempt(...)` so the sender's hot path doesn't
 *     await the ledger write. The pg connection pool is shared with
 *     the dispatcher's read queries; awaiting here would block the
 *     next channel in the cascade for no operational benefit.
 *
 * Result discriminator:
 *   * `"ok"`       — the sender returned a successful `SendOutcome`.
 *   * `"error"`    — the sender returned `ok: false` with a
 *                    classified failure (hard or soft reject).
 *   * `"skipped"`  — soft "no recipient" / "config missing" cases
 *                    the sender contracts surface without contacting
 *                    the upstream provider.
 */
interface PushAttemptRecordBase {
  /** The row's id, for a send whose end is written later (`settleWaitingAttempt`). */
  id?: string;
  channel: "APNS" | "WEB_PUSH" | "TELEGRAM" | "NTFY" | "WEBHOOK" | "EMAIL";
  eventType: string;
  result: "ok" | "error" | "skipped";
  reason?: string | null;
}

/** Existing self-delivery callers map the record and recipient to one account. */
interface SelfPushAttemptRecord extends PushAttemptRecordBase {
  userId: string;
  recordUserId?: never;
  recipientUserId?: never;
}

/** Managed delivery always supplies both principals without inference. */
interface AttributedPushAttemptRecord extends PushAttemptRecordBase {
  userId?: never;
  recordUserId: string;
  recipientUserId: string;
}

export type PushAttemptRecord =
  SelfPushAttemptRecord | AttributedPushAttemptRecord;

/**
 * Preserve the supplied record subject while a sender records delivery for
 * the recipient selected by the dispatcher. The legacy `userId` property in
 * sender call sites is deliberately ignored here: 0298 stores it as a
 * recipient mirror and the explicit pair is authoritative.
 */
export function recordPushAttemptForPayload(
  payload: Pick<NotificationPayload, "recordUserId" | "recipientUserId">,
  legacyUserId: string,
  record: PushAttemptRecordBase & { userId?: string },
): void {
  const hasRecordUserId = payload.recordUserId !== undefined;
  const hasRecipientUserId = payload.recipientUserId !== undefined;

  if (hasRecordUserId !== hasRecipientUserId) {
    getEvent()?.addWarning(
      "push_attempt_ledger_write_failed invalid_attribution",
    );
    return;
  }

  if (!hasRecordUserId) {
    recordPushAttempt({
      id: record.id,
      userId: legacyUserId,
      channel: record.channel,
      eventType: record.eventType,
      result: record.result,
      reason: record.reason,
    });
    return;
  }

  recordPushAttempt({
    id: record.id,
    recordUserId: payload.recordUserId!,
    recipientUserId: payload.recipientUserId!,
    channel: record.channel,
    eventType: record.eventType,
    result: record.result,
    reason: record.reason,
  });
}

export function recordPushAttempt(record: PushAttemptRecord): void {
  const recordUserId = "userId" in record ? record.userId : record.recordUserId;
  const recipientUserId =
    "userId" in record ? record.userId : record.recipientUserId;

  if (!recordUserId || !recipientUserId) {
    getEvent()?.addWarning(
      "push_attempt_ledger_write_failed invalid_attribution",
    );
    return;
  }

  // The `void` here is the doubly-explicit form: we want neither the
  // caller nor a linter to wait on this promise. The `.catch` traps
  // a rejected promise without surfacing it to the caller.
  fireAndForget(
    () =>
      prisma.pushAttempt
        .create({
          data: {
            ...(record.id ? { id: record.id } : {}),
            userId: recipientUserId,
            recordUserId,
            recipientUserId,
            channel: record.channel,
            eventType: record.eventType,
            result: record.result,
            reason: record.reason ?? null,
          },
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : "unknown_error";
          getEvent()?.addWarning(
            `push_attempt_ledger_write_failed channel=${record.channel} reason=${message}`,
          );
        }),
    { action: "notification.push_attempt.record" },
  );
}

/**
 * The end of a push whose send was recorded as waiting: row `id` turns from
 * `skipped` into the end, so whoever counts attempts counts the push once and
 * a job that looks for today's `ok` finds it at the time it was sent. A send
 * to several devices has one row; the first end takes it, and any further
 * device's end is a row of its own, as is one that finds no waiting row.
 */
export function settleWaitingAttempt(
  id: string,
  record: SelfPushAttemptRecord,
): void {
  fireAndForget(
    async () => {
      try {
        const { count } = await prisma.pushAttempt.updateMany({
          where: { id, result: "skipped" },
          data: { result: record.result, reason: record.reason ?? null },
        });
        if (count === 0) recordPushAttempt(record);
      } catch (err) {
        const message = err instanceof Error ? err.message : "unknown_error";
        getEvent()?.addWarning(
          `push_attempt_ledger_write_failed channel=${record.channel} reason=${message}`,
        );
      }
    },
    { action: "notification.push_attempt.settle" },
  );
}
