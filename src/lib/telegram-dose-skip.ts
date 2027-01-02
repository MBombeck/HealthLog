/**
 * Telegram's "Skip" on a dose reminder: the dose of its own message
 * (`telegram-dose-button.ts`), and the answer that names it.
 */
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  alreadyRecordedReply,
  replyForDose,
} from "@/lib/telegram-already-recorded";
import { findTelegramDoseMedication } from "@/lib/telegram-dose-medications";
import {
  markMedicationSkipped,
  type ReminderTap,
} from "@/lib/telegram-dose-writes";

/** Skips the dose of the message; `done` when the message can go. */
export async function answerDoseSkip(input: {
  user: { id: string; timezone: string | null };
  locale: Locale;
  medicationId: string;
  tap: ReminderTap;
}): Promise<{ reply: string; done: boolean }> {
  const { user, locale, medicationId, tap } = input;
  const { t } = getServerTranslator(locale);
  const medication = await findTelegramDoseMedication(user.id, user.timezone, {
    id: medicationId,
  });
  if (!medication) {
    return { reply: t("telegram.errorMedicationNotFound"), done: false };
  }
  const skip = await markMedicationSkipped({
    userId: user.id,
    userTz: user.timezone,
    medicationId: medication.id,
    tap,
  });
  if (!skip) return { reply: t("telegram.reminderNotAnswerable"), done: false };
  const { slot, before } = skip;
  const reply = before
    ? await alreadyRecordedReply({ user, locale, medication, row: before })
    : t("telegram.skipped", { name: medication.name });
  return {
    reply: await replyForDose({ user, locale, slot, reply }),
    done: true,
  };
}
