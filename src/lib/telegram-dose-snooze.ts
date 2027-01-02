/**
 * Telegram's "Remind me later" on a dose reminder: `snooze:{medicationId}:{minutes}`,
 * with the dose of its message behind it (`telegram-dose-button.ts`).
 *
 * The reminder's button carries the person's snooze length
 * (`notificationPrefs.medication.snoozeMinutes`, the one value the web card
 * and the app use); a button from an older message (the former 1 h / 3 h
 * pair) still answers with its own minutes. Either way the minutes are held
 * to the setting's range, so a hand-made callback cannot park a medication
 * for days.
 */
import { snoozeData } from "@/lib/medications/snooze-scope";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { prisma } from "@/lib/db";
import type { Locale } from "@/lib/i18n/config";
import { loadReminderSlots } from "@/lib/medications/scheduling/reminder-slots";
import { loadRemindableMedications } from "@/lib/medications/scheduling/remindable-medications";
import {
  alreadyRecordedReply,
  replyForDose,
} from "@/lib/telegram-already-recorded";
import {
  recordedAnswer,
  resolveReminderSlot,
  type ReminderTap,
} from "@/lib/telegram-dose-writes";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { findTelegramDoseMedication } from "@/lib/telegram-dose-medications";
import {
  MAX_SNOOZE_MINUTES,
  MIN_SNOOZE_MINUTES,
} from "@/lib/medications/snooze-length";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** The minutes a snooze callback asks for, held to the range; NaN when absent. */
export function snoozeMinutesOfCallback(data: string): number {
  const asked = parseInt(data.split(":")[2] ?? "", 10);
  return Number.isFinite(asked)
    ? Math.min(Math.max(asked, MIN_SNOOZE_MINUTES), MAX_SNOOZE_MINUTES)
    : NaN;
}

/** Whether this dose is open and the reminder check brings it back after the snooze. */
async function isPutOffBy(
  user: { id: string; timezone: string | null },
  medicationId: string,
  slot: Date,
  until: Date,
  now: Date,
): Promise<boolean> {
  const medication = (await loadRemindableMedications(prisma, user.id)).find(
    (m) => m.id === medicationId,
  );
  if (!medication) return false;
  const { putOff } = await loadReminderSlots(
    prisma,
    { ...medication, snoozedUntil: until, snooze: { snoozedAt: now } },
    user.timezone || DEFAULT_TIMEZONE,
    now,
  );
  return putOff.has(slot.getTime());
}

export async function answerDoseSnooze(input: {
  data: string;
  tap: ReminderTap;
  locale: Locale;
  user: { id: string; timezone: string | null };
  t: Translate;
  /** Answer the callback with this text. */
  reply: (text: string) => Promise<unknown>;
  /** After the snooze: drop the reminder message and its tracking. */
  done: () => Promise<void>;
}): Promise<void> {
  const { data, tap, locale, user, t, reply, done } = input;
  const medicationId = data.split(":")[1];
  const minutes = snoozeMinutesOfCallback(data);
  if (!medicationId || !Number.isFinite(minutes)) {
    await reply(t("telegram.errorInvalidAction"));
    return;
  }
  const medication = await findTelegramDoseMedication(user.id, user.timezone, {
    id: medicationId,
  });
  if (!medication) {
    await reply(t("telegram.errorMedicationNotFound"));
    return;
  }
  const now = new Date();
  const until = new Date(now.getTime() + minutes * 60000);
  const slot = await resolveReminderSlot({
    userId: user.id,
    medicationId,
    userTz: user.timezone || DEFAULT_TIMEZONE,
    tap,
  });
  const answered = slot && (await recordedAnswer(user.id, medicationId, slot));
  if (answered) {
    await reply(
      await replyForDose({
        user,
        locale,
        slot,
        reply: await alreadyRecordedReply({
          user,
          locale,
          medication,
          row: answered,
        }),
      }),
    );
    await done();
    return;
  }
  // A snooze holds the dose open now. For a dose that is over it would put off
  // the next one instead.
  if (!slot || !(await isPutOffBy(user, medicationId, slot, until, now))) {
    await reply(t("telegram.reminderNotAnswerable"));
    return;
  }
  await prisma.medication.update({
    where: { id: medication.id },
    data: snoozeData(until, now),
  });
  // The snoozed dose is no longer due on the phone either.
  afterDoseChange({ userId: user.id, scope: "intakes" });
  await reply(
    t("telegram.snoozedFor", {
      name: medication.name,
      duration: t("telegram.snoozeMinutes", { minutes }),
    }),
  );
  await done();
}
