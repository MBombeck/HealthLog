/**
 * The dose writes a Telegram button records: a take and a skip, each
 * converging onto the slot the reminder message names. Split out of
 * `telegram-webhook-handlers.ts` so the handlers stay dispatch; every write
 * here ends like a web write does (caches, the rollup of the day, the
 * cross-device intake sync).
 */
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { doseTranslator } from "@/lib/medications/dose-state/terms";
import { resolveNamedSlotForWrite } from "@/lib/medications/scheduling/skip-slot";
import { snoozeData } from "@/lib/medications/snooze-scope";
import type { MedicationIntakeEvent, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  createAdHocIntake,
  slotOfStoredRow,
} from "@/lib/medications/ad-hoc-intake";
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
import { holdsTake } from "@/lib/medications/scheduling/holds-take";
import { findKeyedIntake } from "@/lib/medications/scheduling/replaced-outcome";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { getUserTodayBounds, localHmAsUtc } from "@/lib/tz/local-day";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { recordedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { findTelegramDoseMedication } from "@/lib/telegram-dose-medications";
import { alreadyRecordedReply } from "@/lib/telegram-already-recorded";
import { extraDoseReply } from "@/lib/telegram-extra-dose";

/**
 * The slot a Telegram action should converge onto.
 *
 * The reminder context knows its own slot: the dispatcher records every
 * reminder message as a `TelegramReminderMessage` row carrying the
 * local `date` + `timeOfDay` of the dose it fired for. When the action
 * callback carries the chat/message ids, that row names the EXACT slot
 * — preferred over band attribution, which would orphan a confirmation
 * tapped hours after the reminder (band closed → ad-hoc) even though
 * the user is answering a specific dose prompt.
 *
 * Returns the canonical band anchor (validated against the schedule's
 * real slots), or `null` when no reminder row matches / the instant is
 * not a real slot — the caller then falls back to band attribution.
 */
async function resolveReminderSlot(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  chatId: string;
  messageId: number;
}): Promise<Date | null> {
  const reminder = await prisma.telegramReminderMessage.findFirst({
    where: {
      recipientUserId: input.userId,
      medicationId: input.medicationId,
      chatId: input.chatId,
      messageId: input.messageId,
    },
    select: { date: true, timeOfDay: true },
  });
  if (!reminder) return null;
  const instant = reminderLocalInstant(
    reminder.date,
    reminder.timeOfDay,
    input.userTz,
  );
  if (!instant) return null;
  // Validate against the medication's real band anchors so a stale or
  // malformed reminder row can never park a dose on a non-slot instant.
  const { userId, medicationId, userTz } = input;
  const medication = { userId, medicationId, userTz };
  return (
    (await slotOfPin({ ...medication, slotInstant: instant })) ??
    // The open dose of a plan counted from the last one, as on the page: by
    // the clock an early take stood on its own minute.
    pinnedOpenRollingDose({ ...medication, takenAt: new Date(), pin: instant })
  );
}

/**
 * Mint the UTC instant of local `timeOfDay` on the local calendar day
 * `date` (YYYY-MM-DD) in `tz`. Probes a reference instant a day either
 * side of UTC noon so the result is correct in every zone offset, then
 * derives the DST-correct instant via `localHmAsUtc`.
 */
function reminderLocalInstant(
  date: string,
  timeOfDay: string,
  tz: string,
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(timeOfDay)) {
    return null;
  }
  const [hour, minute] = timeOfDay.split(":").map(Number);
  const base = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return null;
  for (const shiftDays of [0, -1, 1]) {
    const ref = new Date(base.getTime() + shiftDays * 24 * 60 * 60 * 1000);
    const parts = wallClockInTz(ref, tz);
    const localDay = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(
      parts.day,
    ).padStart(2, "0")}`;
    if (localDay === date) return localHmAsUtc(ref, tz, hour, minute);
  }
  return null;
}

export async function markMedicationTaken(
  userId: string,
  medicationId: string,
  idempotencyKey: string,
  locale: Locale,
  userTz: string | null,
  reminderRef?: { chatId: string; messageId: number },
): Promise<{ ok: boolean; message: string; medicationName?: string }> {
  const { t } = getServerTranslator(locale);
  const tz = userTz || DEFAULT_TIMEZONE;
  // The reminder's own slot, when the message names one: the course is
  // judged on that dose, not on the moment of the tap.
  const reminderSlot = reminderRef
    ? await resolveReminderSlot({
        userId,
        medicationId,
        userTz: tz,
        chatId: reminderRef.chatId,
        messageId: reminderRef.messageId,
      })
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
    // Prefer the reminder's own slot (the message names the dose it fired
    // for); fall back to band attribution on the tap instant.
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

  return {
    ok: true,
    message: await takenReply({
      user: { id: userId, timezone: userTz },
      locale,
      medication,
      existing,
      recordedBefore,
      offPlan,
    }),
    medicationName: medication.name,
  };
}

/** What the bot says to a take, whatever became of it. */
async function takenReply(input: {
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

/**
 * Record a Telegram "skip" on the dose the reminder message names, or on the
 * band the skip moment falls in. Idempotent per message. A skip on a slot
 * that already holds a take (an old reminder button after the pill box
 * recorded the dose) writes nothing and answers with the row that holds it.
 */
export async function markMedicationSkipped(input: {
  userId: string;
  userTz: string | null;
  medicationId: string;
  chatId: string;
  messageId: number | undefined;
}): Promise<"skipped" | MedicationIntakeEvent> {
  const { userId, userTz, medicationId, chatId, messageId } = input;
  const msgId = messageId ?? "na";
  const idempotencyKey =
    `telegram:skip:${chatId}:${msgId}:${medicationId}`.slice(0, 128);

  const existing = await findKeyedIntake(prisma, userId, idempotencyKey);
  if (existing && holdsTake(existing)) return existing;

  let skippedScheduledFor: Date | null = null;
  if (!existing) {
    const skipMoment = new Date();
    const tz = userTz || DEFAULT_TIMEZONE;
    // The rest of the person's own day, not of the server's: the process
    // runs in UTC, so a Berlin skip after 01:00 used to snooze the next
    // local morning's reminders as well.
    const endOfDay = getUserTodayBounds(skipMoment, tz).end;

    // A Telegram skip answers a specific dose prompt, so it
    // must converge onto the slot's pending row like a take does. The
    // old shape inserted a second row anchored at `now` and left the
    // pending REMINDER row open to auto-miss — the user's deliberate
    // skip recorded as a miss AND an orphan. Prefer the reminder's own
    // slot; fall back to the band the skip moment falls in.
    let canonicalSlot: Date | null =
      messageId !== undefined
        ? await resolveReminderSlot({
            userId: userId,
            medicationId: medicationId,
            userTz: tz,
            chatId,
            messageId,
          })
        : null;
    if (canonicalSlot === null) {
      canonicalSlot = await resolveNamedSlotForWrite({
        userId,
        medicationId,
        userTz: tz,
        instant: skipMoment,
        skip: true,
      });
    }

    // Atomic like the take path: the skip row and the rest-of-day
    // snooze commit together, so a failure can never leave the user
    // re-reminded for a recorded skip or silenced without one.
    const record = async (tx: Prisma.TransactionClient) => {
      let alreadyTaken: MedicationIntakeEvent | null = null;
      let slotScheduledFor: Date;
      let eventId: string;
      if (canonicalSlot) {
        const applied = await applyCanonicalSlotWrite({
          client: tx,
          userId: userId,
          medicationId: medicationId,
          canonicalSlot,
          takenAt: null,
          skipped: true,
          isExplicitTaken: false,
          isExplicitSkip: true,
          idempotencyKey,
          createSource: "REMINDER",
          takenVia: "TELEGRAM",
        });
        if (applied.alreadyTaken) alreadyTaken = applied.row;
        slotScheduledFor = applied.row.scheduledFor;
        eventId = applied.row.id;
      } else {
        const created = await createAdHocIntake(tx, {
          userId: userId,
          medicationId: medicationId,
          scheduledFor: skipMoment,
          takenAt: null,
          skipped: true,
          source: "REMINDER",
          idempotencyKey,
        });
        slotScheduledFor = created.scheduledFor;
        eventId = created.id;
      }
      // A skip on a slot answers that slot, and the worker never reminds
      // an answered slot, so no snooze is needed. Snoozing the medication
      // to the end of the day here made every other open slot of it read
      // as snoozed in the today list. Only a skip that found no slot falls
      // back to the snooze, which the worker and the today list both scope
      // to the dose that was open (`snooze-scope.ts`).
      if (!canonicalSlot) {
        await tx.medication.update({
          where: { id: medicationId },
          data: snoozeData(endOfDay),
        });
      }
      return { slotScheduledFor, eventId, alreadyTaken };
    };
    const writtenSkip = await retryLostRace(() => prisma.$transaction(record));
    if (writtenSkip.alreadyTaken) return writtenSkip.alreadyTaken;
    skippedScheduledFor = writtenSkip.slotScheduledFor;
    afterDoseChange({
      scope: "intakes",
      userId,
      originDeviceToken: null,
      recorded: recordedEventOf(
        {
          id: writtenSkip.eventId,
          medicationId,
          scheduledFor: writtenSkip.slotScheduledFor,
          takenAt: null,
          skipped: true,
        },
        "TELEGRAM",
      ),
    });
  }

  // Refresh the compliance rollup for the skipped
  // event's user-day so the next read sees the (scheduled, skipped)
  // counts incremented.
  if (skippedScheduledFor) {
    await refreshDoseSlot({
      userId: userId,
      medicationId: medicationId,
      scheduledFor: skippedScheduledFor,
      tz: userTz,
    });
  }
  return "skipped";
}
