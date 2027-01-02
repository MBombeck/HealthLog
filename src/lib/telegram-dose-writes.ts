/**
 * The dose writes a Telegram button records: a take and a skip, each
 * converging onto the slot the reminder message names. Split out of
 * `telegram-webhook-handlers.ts` so the handlers stay dispatch; every write
 * here ends like a web write does (caches, the rollup of the day, the
 * cross-device intake sync).
 */
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { doseTranslator } from "@/lib/medications/dose-state/terms";
import type { MedicationIntakeEvent, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { slotOfStoredRow } from "@/lib/medications/ad-hoc-intake";
import { createAdHocTake } from "@/lib/medications/ad-hoc-take";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { Locale } from "@/lib/i18n/config";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import {
  applyCanonicalSlotWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import {
  bindNamedTake,
  pinnedOpenRollingDose,
  slotOfPin,
} from "@/lib/medications/scheduling/named-slot";
import { takeBeforeMove } from "@/lib/medications/scheduling/take-before-move";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import { findKeyedIntake } from "@/lib/medications/scheduling/replaced-outcome";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { instantOfNamedDose, type NamedDose } from "@/lib/telegram-dose-button";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { recordedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { findTelegramDoseMedication } from "@/lib/telegram-dose-medications";
import {
  alreadyRecordedReply,
  replyForDose,
} from "@/lib/telegram-already-recorded";
import { extraDoseReply } from "@/lib/telegram-extra-dose";

/** A tap on a dose reminder: the message, and the dose its button carries. */
export interface ReminderTap {
  chatId: string;
  messageId: number | undefined;
  /** Null on a button sent before the buttons carried their dose. */
  dose: NamedDose | null;
}

/**
 * The slot a reminder's button answers, or null when its dose cannot be told
 * any more. Null never means "by the clock": a second message of a dose
 * already taken was stored on the next one that way, and that one was not
 * asked for again.
 *
 * The button names its dose. One sent before it did is looked up by its
 * message, which the sender stores with the day and time of the dose.
 */
export async function resolveReminderSlot(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  tap: ReminderTap;
}): Promise<Date | null> {
  const { userId, medicationId, userTz, tap } = input;
  const dose = tap.dose ?? (await doseOfMessage(input));
  const instant = dose && instantOfNamedDose(dose, userTz);
  if (!instant) return null;
  // Validate against the medication's real band anchors so a stale or
  // malformed name can never park a dose on a non-slot instant.
  const medication = { userId, medicationId, userTz };
  const slot =
    (await slotOfPin({ ...medication, slotInstant: instant })) ??
    // The open dose of a plan counted from the last one, as on the page: by
    // the clock an early take stood on its own minute.
    (await pinnedOpenRollingDose({
      ...medication,
      takenAt: new Date(),
      pin: instant,
    }));
  if (slot) return slot;
  // Answered since, and the plan has moved on from it: still this dose.
  return (await recordedAnswer(userId, medicationId, instant)) ? instant : null;
}

async function doseOfMessage(input: {
  userId: string;
  medicationId: string;
  tap: ReminderTap;
}): Promise<NamedDose | null> {
  const { chatId, messageId } = input.tap;
  if (messageId === undefined) return null;
  const sent = await prisma.telegramReminderMessage.findFirst({
    where: {
      recipientUserId: input.userId,
      medicationId: input.medicationId,
      chatId,
      messageId,
    },
    // Another bot counts its messages from one again.
    orderBy: { sentAt: "desc" },
    select: {
      date: true,
      timeOfDay: true,
      schedule: { select: { windowStart: true } },
    },
  });
  return (
    sent && {
      date: sent.date,
      // Stored empty for a plan without times of its own.
      timeOfDay: sent.timeOfDay || sent.schedule.windowStart,
    }
  );
}

export async function markMedicationTaken(
  userId: string,
  medicationId: string,
  idempotencyKey: string,
  locale: Locale,
  userTz: string | null,
  /** The reminder tapped; left out for `/add` and a typed word. */
  tap?: ReminderTap,
): Promise<{
  ok: boolean;
  message: string;
  medicationName?: string;
  /** The dose of the message cannot be told any more: nothing was stored. */
  unmatched?: true;
}> {
  const { t } = getServerTranslator(locale);
  const tz = userTz || DEFAULT_TIMEZONE;
  // The reminder's own slot, when the message names one: the course is
  // judged on that dose, not on the moment of the tap.
  const reminderSlot = tap
    ? await resolveReminderSlot({ userId, medicationId, userTz: tz, tap })
    : null;
  const medication = await findTelegramDoseMedication(
    userId,
    userTz,
    { id: medicationId },
    reminderSlot ?? undefined,
  );
  if (!medication) {
    return { ok: false, message: t("telegram.errorMedicationInactive") };
  }

  // A message delivered twice, whatever became of the dose since. The key
  // names the medication as well.
  const existing = await findKeyedIntake(prisma, userId, idempotencyKey);
  if (!existing && tap && !reminderSlot) {
    return {
      ok: false,
      message: t("telegram.reminderNotAnswerable"),
      unmatched: true,
    };
  }

  let scheduledFor: Date | null = null;
  // The slot already held a take (another device, the pill box): this tap
  // recorded nothing, and the answer says so.
  let recordedBefore: MedicationIntakeEvent | null = null;
  // The row of this tap, when it was stored on no dose of the plan.
  let offPlan: { eventId: string; takenAt: Date } | null = null;
  if (!existing) {
    const takenAt = new Date();

    // Converge onto the slot's canonical row instead of bare-
    // creating a second row anchored at `now`. The old shape left the
    // worker-minted pending REMINDER row open: the slot later auto-missed
    // and compliance punished a dose the user explicitly confirmed.
    // A reminder's button names its dose; `/add` and a typed word go by the
    // clock.
    const { slotInstant: bandSlot } = await resolveSlotForWriteByBand({
      userId,
      medicationId: medication.id,
      userTz: tz,
      takenAt,
    });
    // A tap that names no dose may be another plan's (`take-among-plans.ts`).
    const bound = await bindNamedTake({
      userId,
      medicationId: medication.id,
      userTz: tz,
      takenAt,
      bandSlot,
      namedSlot: undefined,
      takenVia: "TELEGRAM",
    });
    const before =
      reminderSlot &&
      (await takeBeforeMove({
        userId,
        medicationId: medication.id,
        slot: reminderSlot,
      }));
    const canonicalSlot =
      before?.scheduledFor ?? reminderSlot ?? bound.canonicalSlot;
    // "Missed" is said after the dose's window has closed, so a tap on it
    // lies outside that window, in none or in the next dose's. Pinned, the
    // take stays on the dose the message named; unpinned, the ledger and the
    // reminders would place it by its clock time.
    const attributionSource = !reminderSlot
      ? bound.attributionSource
      : reminderSlot.getTime() === bandSlot?.getTime()
        ? "AUTO"
        : "USER_PIN";

    // The intake write and the snooze reset commit atomically — a
    // recorded dose must never leave the medication snoozed-out of its
    // own reminders, and a snooze reset must never land without the dose
    // (the pre-band shape used a batch transaction here; the slot
    // convergence dropped it). The stock moves in it too. A race with
    // another writer rolls the whole write back and runs it once more.
    const record = async (tx: Prisma.TransactionClient) => {
      let slotScheduledFor: Date;
      let eventId: string;
      let alreadyTaken: MedicationIntakeEvent | null = null;
      if (canonicalSlot) {
        const applied = await applyCanonicalSlotWrite({
          client: tx,
          userId,
          medicationId: medication.id,
          canonicalSlot,
          takenAt,
          skipped: false,
          isExplicitTaken: true,
          isExplicitSkip: false,
          idempotencyKey,
          createSource: "REMINDER",
          attributionSource,
          takenVia: "TELEGRAM",
        });
        slotScheduledFor = applied.row.scheduledFor;
        eventId = applied.row.id;
        if (applied.alreadyTaken) alreadyTaken = applied.row;
      } else {
        // Ad-hoc / PRN — standalone row under the documented contract
        // (`scheduledFor = takenAt`), off any slot row on the same instant.
        const { row: created, isRepeat } = await createAdHocTake(tx, {
          userId,
          medicationId: medication.id,
          scheduledFor: takenAt,
          takenAt,
          skipped: false,
          source: "REMINDER",
          takenVia: "TELEGRAM",
          idempotencyKey,
          attributionSource,
        });
        if (isRepeat) alreadyTaken = created;
        slotScheduledFor = created.scheduledFor;
        eventId = created.id;
      }
      await tx.medication.update({
        where: { id: medication.id },
        data: { snoozedUntil: null },
      });
      return { slotScheduledFor, eventId, alreadyTaken };
    };
    const written = await retryLostRace(() => prisma.$transaction(record));
    scheduledFor = written.slotScheduledFor;
    recordedBefore = written.alreadyTaken;
    if (!canonicalSlot) offPlan = { eventId: written.eventId, takenAt };
    // The confirmation must reflect on the next read (today feed, card
    // pill, compliance) rather than wait out the cache TTL.
    // Wake the owner's iOS devices like a web take does, so a running Live
    // Activity and the widgets reconcile a dose confirmed in Telegram.
    afterDoseChange({
      scope: "intakes",
      userId,
      originDeviceToken: null,
      recorded: written.alreadyTaken
        ? undefined
        : recordedEventOf(
            {
              id: written.eventId,
              medicationId: medication.id,
              scheduledFor: written.slotScheduledFor,
              takenAt,
              skipped: false,
            },
            "TELEGRAM",
          ),
    });
  }

  // Refresh the compliance rollup for the
  // affected day so the next read after the cache miss reflects the
  // new dose. Only fires when the write landed a row.
  if (scheduledFor) {
    await refreshDoseSlot({
      userId,
      medicationId: medication.id,
      scheduledFor,
      tz: userTz,
    });
  }

  const message = await takenReply({
    user: { id: userId, timezone: userTz },
    locale,
    medication,
    existing,
    recordedBefore,
    offPlan,
    slot: reminderSlot,
  });
  return { ok: true, message, medicationName: medication.name };
}

type TakenReply = Parameters<typeof replyToTake>[0];

/** What the bot says to a take, led by the dose where a button named one. */
async function takenReply(
  input: TakenReply & { slot: Date | null },
): Promise<string> {
  const { user, locale, slot } = input;
  const reply = await replyToTake(input);
  return slot ? replyForDose({ user, locale, slot, reply }) : reply;
}

async function replyToTake(input: {
  user: { id: string; timezone: string | null };
  locale: Locale;
  medication: Parameters<typeof extraDoseReply>[0]["medication"];
  existing: MedicationIntakeEvent | null;
  recordedBefore: MedicationIntakeEvent | null;
  offPlan: { eventId: string; takenAt: Date } | null;
}): Promise<string> {
  const { user, locale, medication, existing, recordedBefore, offPlan } = input;
  const recorded = existing ?? recordedBefore;
  if (recorded) {
    return alreadyRecordedReply({
      user,
      locale,
      medication,
      row: recorded,
      onPlan: recordedBefore !== null || slotOfStoredRow(recorded) !== null,
    });
  }
  const extra =
    offPlan && (await extraDoseReply({ user, locale, medication, ...offPlan }));
  const { t } = getServerTranslator(locale);
  return (
    extra ??
    doseTranslator(t, shownDeliveryForm(medication))(
      "telegram.recordedAsTaken",
      { name: medication.name },
    )
  );
}

/** The take or skip the person already recorded on the dose. */
export async function recordedAnswer(
  userId: string,
  medicationId: string,
  slot: Date,
): Promise<MedicationIntakeEvent | null> {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      scheduledFor: slot,
      deletedAt: null,
      ...TRACKED_INTAKE_EVENT_WHERE,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows.find(holdsAnswer) ?? null;
}

/**
 * Record a Telegram "skip" on the dose the reminder message names. Idempotent
 * per message. A dose already answered (taken by the pill box, skipped on
 * another message of it) is left as it is and its row returned as `before`.
 * Null when the dose cannot be told any more: nothing is stored.
 */
export async function markMedicationSkipped(input: {
  userId: string;
  userTz: string | null;
  medicationId: string;
  tap: ReminderTap;
}): Promise<{ slot: Date; before: MedicationIntakeEvent | null } | null> {
  const { userId, userTz, medicationId, tap } = input;
  const idempotencyKey =
    `telegram:skip:${tap.chatId}:${tap.messageId ?? "na"}:${medicationId}`.slice(
      0,
      128,
    );

  const existing = await findKeyedIntake(prisma, userId, idempotencyKey);
  if (existing) {
    return {
      slot: existing.scheduledFor,
      before: holdsTake(existing) ? existing : null,
    };
  }

  // The skip converges onto the slot's pending row like a take does. A
  // second row anchored at `now` left the pending one open to auto-miss.
  const canonicalSlot = await resolveReminderSlot({
    userId,
    medicationId,
    userTz: userTz || DEFAULT_TIMEZONE,
    tap,
  });
  if (!canonicalSlot) return null;
  const before = await recordedAnswer(userId, medicationId, canonicalSlot);
  if (before) return { slot: canonicalSlot, before };

  const written = await retryLostRace(() =>
    prisma.$transaction((tx) =>
      applyCanonicalSlotWrite({
        client: tx,
        userId,
        medicationId,
        canonicalSlot,
        takenAt: null,
        skipped: true,
        isExplicitTaken: false,
        isExplicitSkip: true,
        idempotencyKey,
        createSource: "REMINDER",
        takenVia: "TELEGRAM",
      }),
    ),
  );
  if (written.alreadyTaken) {
    return { slot: canonicalSlot, before: written.row };
  }
  afterDoseChange({
    scope: "intakes",
    userId,
    originDeviceToken: null,
    recorded: recordedEventOf(
      {
        id: written.row.id,
        medicationId,
        scheduledFor: written.row.scheduledFor,
        takenAt: null,
        skipped: true,
      },
      "TELEGRAM",
    ),
  });

  // Refresh the compliance rollup for the skipped
  // event's user-day so the next read sees the (scheduled, skipped)
  // counts incremented.
  await refreshDoseSlot({
    userId,
    medicationId,
    scheduledFor: written.row.scheduledFor,
    tz: userTz,
  });
  return { slot: canonicalSlot, before: null };
}
