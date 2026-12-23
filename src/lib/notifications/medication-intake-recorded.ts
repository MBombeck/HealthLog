/**
 * The visible confirmation that a dose was recorded somewhere else:
 * `MEDICATION_INTAKE_RECORDED`.
 *
 * The silent intake sync is a hint. Apple throttles it to a few per hour and
 * never delivers it to a force-quit app, and a reminder the iPhone scheduled
 * locally can only be withdrawn by the app itself or by its Notification
 * Service Extension, which runs only for a REMOTE alert. So a take or a skip
 * a person records on the web, in Telegram, through the ingest hook or on
 * another device also sends this quiet alert to the owner's iOS devices other
 * than the one that recorded it. The extension reads the payload, withdraws
 * the matching local reminder and shows the neutral text, or nothing. The
 * automatic passes (auto-take, auto-miss) send none: they reach the app
 * through the silent intake sync only.
 *
 * Wire (APNs): `apns-push-type: alert`, priority 5, `apns-collapse-id` per
 * slot (per intake when it answers none), `aps.mutable-content: 1`, `aps.interruption-level: passive`,
 * `aps.thread-id` per medication, and a neutral localised alert with no
 * medication name, like every medication push without a name. Custom keys
 * beside `aps`: `eventType`, `medicationId`, `intakeId`, `slotInstant`,
 * `outcome` (`taken` | `skipped` | `reopened`), `takenAt` and `takenVia`
 * (both null on a skip and on `reopened`), and `asOf`, the server instant
 * the outcome was recorded. `slotInstant` is the slot the dose answers, and
 * null on an additional take (`intakeRecordedEventOf`). The sealed envelope carries the same fields in
 * `d`.
 *
 * `reopened` announces a slot that was taken or skipped and is open again:
 * the take or skip was deleted, reverted, or moved to another slot, on the
 * web, in the app or anywhere else (`reopenedEventOf`). It goes the same way
 * as a confirmation: the same switch, the same devices, the same collapse id
 * per slot (so it replaces the confirmation it undoes), sealed wherever the
 * device has a push key, and over the relay as an ordinary alert with the
 * class lifetime. Its text is neutral, like the confirmation's.
 *
 * Gating: the APNs channel must be enabled; an explicit per-channel
 * preference row for this event wins; without one the confirmation is on
 * for an account whose phone keeps its own medication reminders (the
 * account-wide `clientManaged` switch, or a device registered for client
 * delivery) and off otherwise. Every send writes one `push_attempts` row.
 *
 * Rate: one push per slot per coalescing window. Several writes of one slot
 * inside the window send the last state once.
 */
import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import { withBackgroundEvent } from "@/lib/logging/background";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { locales, type Locale } from "@/lib/i18n/config";
import {
  loadApnsConfig,
  sendApnsRawPush,
} from "@/lib/notifications/senders/apns";
import { recordPushAttempt } from "@/lib/notifications/senders/push-attempt-record";
import { resolveEventDefault } from "@/lib/notifications/event-defaults";
import { pendingDeletionOf } from "@/lib/account-deletion/pending";
import {
  loadPushContext,
  ROUTABLE_DEVICE_SELECT,
  sealedOutcome,
} from "@/lib/push-relay/route-device";
import {
  answeredSlotOf,
  type AnsweredDose,
} from "@/lib/medications/answered-slot";
import {
  recordedCollapseId,
  sendSealedIntakeRecorded,
  type RecordedOutcome,
} from "@/lib/push-relay/medication-pushes";
import { ledgerEntry } from "@/lib/push-relay/relay-outbox";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/** What a writer reports of a row it answered or opened again. */
export interface DoseEvent {
  /** The row as it was recorded; on `reopened` as it was before the undo. */
  row: AnsweredDose;
  outcome: RecordedOutcome;
  takenVia: IntakeRecordedEvent["takenVia"];
}

/** The confirmation of a row that now records a take or a skip, else none. */
export function recordedEventOf(
  row: AnsweredDose,
  takenVia: NonNullable<IntakeRecordedEvent["takenVia"]>,
): DoseEvent | undefined {
  if (!row.skipped && row.takenAt === null) return undefined;
  return {
    row,
    outcome: row.skipped ? "skipped" : "taken",
    // A skip has no origin of a take (#191: null on a skip).
    takenVia: row.skipped ? null : takenVia,
  };
}

/**
 * The push of a writer's event: it names the slot the dose answers by the
 * dose ledger (`answered-slot.ts`), never the stored time of the row, which
 * a phone would take for a slot. An additional take answers none and says so.
 * A skip beside a dose already answered, and an undone dose whose slot is not
 * open, leave nothing to say: the silent sync alone goes out.
 */
export async function intakeRecordedEventOf(
  userId: string,
  { row, outcome, takenVia }: DoseEvent,
): Promise<IntakeRecordedEvent | null> {
  const slotInstant = await answeredSlotOf(userId, row, {
    reopened: outcome === "reopened",
  });
  if (outcome !== "taken" && !slotInstant) return null;
  return {
    medicationId: row.medicationId,
    intakeId: row.id,
    slotInstant,
    outcome,
    takenAt: outcome === "taken" ? row.takenAt : null,
    takenVia,
  };
}

/**
 * How far back an undone dose is announced. The app keeps a recorded dose
 * as answered for up to 36 hours without a reload, so an older slot that
 * opens again (a purge, a history edit) needs no push.
 */
export const REOPENED_WINDOW_MS = 36 * 3600_000;

/**
 * The `reopened` announcement of a slot that was answered and is not any
 * more: its row was deleted (`after` null), reverted to open, or moved to
 * another slot. None for a slot that was open before, is still answered, or
 * lies more than {@link REOPENED_WINDOW_MS} back. Every undo writer builds
 * its event here (`src/__tests__/intake-write-sync-push-guard.test.ts`).
 */
export function reopenedEventOf(
  before: AnsweredDose,
  after:
    | (Pick<AnsweredDose, "takenAt" | "skipped"> &
        Partial<Pick<AnsweredDose, "id" | "scheduledFor">>)
    | null,
  now: Date = new Date(),
): DoseEvent | undefined {
  if (before.takenAt === null && !before.skipped) return undefined;
  if (now.getTime() - before.scheduledFor.getTime() > REOPENED_WINDOW_MS) {
    return undefined;
  }
  const moved =
    after?.scheduledFor !== undefined &&
    after.scheduledFor.getTime() !== before.scheduledFor.getTime();
  const stillAnswered = after && (after.takenAt !== null || after.skipped);
  if (stillAnswered && !moved) return undefined;
  return {
    row: stillAnswered && after.id ? { ...before, movedTo: after.id } : before,
    outcome: "reopened",
    takenVia: null,
  };
}

export const INTAKE_RECORDED_EVENT = "MEDICATION_INTAKE_RECORDED";
const COALESCE_WINDOW_MS = 2_000;

export interface IntakeRecordedEvent {
  medicationId: string;
  intakeId: string;
  /** The slot it answers; null for an additional take, which answers none. */
  slotInstant: Date | null;
  /** `reopened`: the slot was answered and is open again (undone). */
  outcome: RecordedOutcome;
  takenAt: Date | null;
  takenVia:
    | "WEB"
    | "APP"
    | "INTEGRATION"
    | "TELEGRAM"
    | "APPLE_HEALTH"
    | "IMPORT"
    | "AUTO"
    | null;
}

interface Pending {
  event: IntakeRecordedEvent;
  originDeviceToken: string | null;
  /** When the server recorded this outcome: the push's `asOf`. */
  asOf: Date;
}

const pending = new Map<string, Pending>();

function slotKey(userId: string, event: IntakeRecordedEvent): string {
  return `${userId}|${recordedCollapseId(event)}`;
}

/** Queue the confirmation of one slot's new outcome. Never throws. */
export function queueIntakeRecorded(input: {
  userId: string;
  event: IntakeRecordedEvent;
  originDeviceToken: string | null;
  /** When the server recorded it. */
  asOf?: Date;
}): void {
  try {
    const key = slotKey(input.userId, input.event);
    const queued = pending.has(key);
    pending.set(key, {
      event: input.event,
      originDeviceToken: input.originDeviceToken,
      asOf: input.asOf ?? new Date(),
    });
    if (queued) return;
    const timer = setTimeout(() => {
      const last = pending.get(key);
      pending.delete(key);
      // Its own wide event: the request that queued it has answered by now,
      // so what the send annotates would otherwise land nowhere.
      if (last) {
        fireAndForget(
          () =>
            withBackgroundEvent("notification.intake_recorded.send", () =>
              sendIntakeRecorded(input.userId, last),
            ),
          { action: "notification.intake_recorded.send" },
        );
      }
    }, COALESCE_WINDOW_MS);
    timer.unref?.();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    getEvent()?.addWarning(
      `medication_intake_recorded_queue_failed: ${message}`,
    );
  }
}

/** One user's events in the order they were written: an undo comes last. */
const announcing = new Map<string, Promise<void>>();

/**
 * Tell the other devices what a write answered or opened again: the slot by
 * the dose ledger, then the visible confirmation of it. `onReopened` gets the
 * slots that are open again. Never throws.
 */
export function announceRecorded(input: {
  userId: string;
  events: readonly DoseEvent[];
  originDeviceToken: string | null;
  onReopened: (
    doses: { medicationId: string; slotInstant: Date }[],
  ) => Promise<void>;
}): Promise<void> {
  const { userId, events, originDeviceToken } = input;
  const asOf = new Date();
  const run = async () => {
    for (const written of events) {
      try {
        const event = await intakeRecordedEventOf(userId, written);
        if (!event) continue;
        queueIntakeRecorded({ userId, event, originDeviceToken, asOf });
        const { medicationId, slotInstant } = event;
        if (event.outcome === "reopened" && slotInstant) {
          await input.onReopened([{ medicationId, slotInstant }]);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        getEvent()?.addWarning(`medication_intake_recorded_failed: ${message}`);
      }
    }
  };
  const turn = (announcing.get(userId) ?? Promise.resolve()).then(run);
  announcing.set(userId, turn);
  return turn.finally(() => {
    if (announcing.get(userId) === turn) announcing.delete(userId);
  });
}

/** Whether the owner gets the confirmation at all (see the module doc). */
export async function recordedConfirmationEnabled(
  userId: string,
): Promise<boolean> {
  const channel = await prisma.notificationChannel.findUnique({
    where: { userId_type: { userId, type: "APNS" } },
    select: {
      enabled: true,
      preferences: {
        where: { eventType: INTAKE_RECORDED_EVENT },
        select: { enabled: true },
      },
    },
  });
  if (!channel?.enabled) return false;
  // Without a stored row, the default the preferences read shows.
  return (
    channel.preferences[0]?.enabled ??
    resolveEventDefault(userId, INTAKE_RECORDED_EVENT)
  );
}

function localeOf(value: string | null | undefined): Locale {
  return value && (locales as readonly string[]).includes(value)
    ? (value as Locale)
    : "en";
}

/** The APNs body of one confirmation. Exported for the contract test. */
export function intakeRecordedPayload(
  event: IntakeRecordedEvent,
  locale: Locale,
  asOf: Date,
): Record<string, unknown> {
  return {
    aps: {
      alert: recordedText(event, locale),
      "mutable-content": 1,
      "interruption-level": "passive",
      "thread-id": `medication-${event.medicationId}`,
    },
    eventType: INTAKE_RECORDED_EVENT,
    medicationId: event.medicationId,
    intakeId: event.intakeId,
    slotInstant: event.slotInstant?.toISOString() ?? null,
    outcome: event.outcome,
    takenAt: event.takenAt?.toISOString() ?? null,
    takenVia: event.takenVia,
    asOf: asOf.toISOString(),
  };
}

const RECORDED_TEXT = {
  taken: {
    title: "notifications.intakeRecorded.title",
    body: "notifications.intakeRecorded.bodyTaken",
  },
  skipped: {
    title: "notifications.intakeRecorded.title",
    body: "notifications.intakeRecorded.bodySkipped",
  },
  reopened: {
    title: "notifications.intakeRecorded.titleReopened",
    body: "notifications.intakeRecorded.bodyReopened",
  },
} as const satisfies Record<RecordedOutcome, { title: string; body: string }>;

/** The neutral localised text of one confirmation. */
function recordedText(event: IntakeRecordedEvent, locale: Locale) {
  const { t } = getServerTranslator(locale);
  const keys = RECORDED_TEXT[event.outcome];
  return { title: t(keys.title), body: t(keys.body) };
}

async function sendIntakeRecorded(userId: string, item: Pending) {
  try {
    const config = loadApnsConfig();
    if (await pendingDeletionOf(userId)) return;
    const [devices, user] = await Promise.all([
      prisma.device.findMany({
        where: { userId, apnsToken: { not: null } },
        select: { token: true, ...ROUTABLE_DEVICE_SELECT },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: { locale: true },
      }),
    ]);
    const sealedAny = devices.some((d) => d.pushKeyPublic !== null);
    if (!config && !sealedAny) return;
    if (!(await recordedConfirmationEnabled(userId))) {
      recordPushAttempt({
        userId,
        channel: "APNS",
        eventType: INTAKE_RECORDED_EVENT,
        result: "skipped",
        reason: "intake_recorded_disabled",
      });
      return;
    }
    const recipients = devices.filter(
      (d) => !item.originDeviceToken || d.token !== item.originDeviceToken,
    );
    if (recipients.length === 0) {
      recordPushAttempt({
        userId,
        channel: "APNS",
        eventType: INTAKE_RECORDED_EVENT,
        result: "skipped",
        reason: "intake_recorded_no_other_devices",
      });
      return;
    }
    const locale = localeOf(user?.locale);
    // `ok` only when every device took the confirmation (`sealedOutcome`):
    // a failure wins over a wait, a wait over a delivery.
    let anyOk = false;
    let failure: string | undefined;
    let waitingOn: string | undefined;
    // Whether any device was handed a push at all, sealed or plaintext.
    let attempted = false;
    const ledger = ledgerEntry(INTAKE_RECORDED_EVENT);
    // A device with a push key gets the confirmation sealed, over this
    // server's APNs key or the relay; never the plaintext below.
    const sealedDevices = recipients.filter((d) => d.pushKeyPublic !== null);
    if (sealedDevices.length > 0) {
      const sealed = await sendSealedIntakeRecorded(
        sealedDevices,
        { ...item.event, asOf: item.asOf },
        recordedText(item.event, locale),
        await loadPushContext(),
        ledger,
      );
      if (sealed.handled.length > 0) {
        attempted = true;
        const outcome = sealedOutcome(sealed);
        if (outcome.result === "ok") anyOk = true;
        else if (outcome.result === "error") failure = outcome.reason;
        // The outbox holds it and tries again until its deadline: not
        // accepted yet, and not the failure `intake_recorded_failed` named.
        else waitingOn = outcome.reason;
      } else if (sealed.lastFailure) {
        failure = sealed.lastFailure;
      }
    }
    const payload = intakeRecordedPayload(item.event, locale, item.asOf);
    for (const device of recipients) {
      if (!config || !device.apnsToken || device.pushKeyPublic) continue;
      attempted = true;
      const result = await sendApnsRawPush({
        deviceToken: device.apnsToken,
        environment:
          device.apnsEnvironment === "production" ? "production" : "sandbox",
        pushType: "alert",
        priority: 5,
        collapseId: recordedCollapseId(item.event),
        payload,
      });
      if (result.ok) anyOk = true;
      else failure = result.reason ?? "intake_recorded_failed";
    }
    // No device had a way to take it (a relay binding to renew, a plaintext
    // device on a server without its own key): nothing was sent, which is a
    // skip with its reason and no failed send.
    if (!attempted && !failure) {
      recordPushAttempt({
        userId,
        channel: "APNS",
        eventType: INTAKE_RECORDED_EVENT,
        result: "skipped",
        reason: "intake_recorded_device_unrouted",
      });
      return;
    }
    recordPushAttempt({
      id: ledger.id,
      userId,
      channel: "APNS",
      eventType: INTAKE_RECORDED_EVENT,
      result: failure
        ? "error"
        : waitingOn
          ? "skipped"
          : anyOk
            ? "ok"
            : "error",
      reason: failure ?? waitingOn ?? (anyOk ? null : "intake_recorded_failed"),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    getEvent()?.addWarning(`medication_intake_recorded_failed: ${message}`);
  }
}
