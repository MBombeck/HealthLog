/**
 * The bot's answer to a tap on a dose that is already recorded.
 */
import type { Locale } from "@/lib/i18n/config";
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { makeFormatters } from "@/lib/format-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { alreadyRecordedAt } from "@/lib/medications/already-recorded";
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { holdsTake } from "@/lib/medications/scheduling/holds-take";

/** Telegram refuses a longer answer to a button, and the tap stays silent. */
export const CALLBACK_ANSWER_MAX = 200;

/** The person's zone, clock and calendar, for a time the bot names. */
export async function botFormatters(
  user: { id: string; timezone: string | null },
  locale: Locale,
) {
  const person = await prisma.user.findFirst({
    where: { id: user.id },
    select: { timeFormat: true, dateFormat: true },
  });
  return makeFormatters(
    locale,
    user.timezone ?? undefined,
    person?.timeFormat ?? "AUTO",
    person?.dateFormat ?? "AUTO",
  );
}

/**
 * Names the time of the recorded take, in the person's zone and formats, and
 * with `onPlan` where to record a real second one: the bot has no extra dose,
 * HealthLog itself does. A row that holds no take (undone or skipped since)
 * has no time to name.
 */
export async function alreadyRecordedReply(input: {
  user: { id: string; timezone: string | null };
  locale: Locale;
  medication: { name: string } & Parameters<typeof shownDeliveryForm>[0];
  row: MedicationIntakeEvent;
  /** The tap was a take of a dose of the plan; a skip leaves it out. */
  onPlan?: boolean;
}): Promise<string> {
  const { user, locale, medication, row } = input;
  const { name } = medication;
  const { t } = getServerTranslator(locale);
  const fmt = await botFormatters(user, locale);
  const said = alreadyRecordedAt({
    t,
    name,
    deliveryForm: shownDeliveryForm(medication),
    takenAt: holdsTake(row) && !row.deletedAt ? row.takenAt : null,
    formatTime: fmt.time,
    formatDay: fmt.dateShortSmart,
  });
  if (!said) return t("telegram.alreadyRecorded", { name });
  const withHint = `${said}\n${t("telegram.extraDoseHint", { form: t("medications.intakeForm.title") })}`;
  return input.onPlan && withHint.length <= CALLBACK_ANSWER_MAX
    ? withHint
    : said;
}

/**
 * The answer to a reminder's button, led by the dose it is about: "08:00:
 * Ramipril recorded as taken.", with the day when that is not today. A button
 * from days ago otherwise reads as if today's dose were ticked.
 */
export async function replyForDose(input: {
  user: { id: string; timezone: string | null };
  locale: Locale;
  slot: Date;
  reply: string;
}): Promise<string> {
  const { user, locale, slot, reply } = input;
  const { t } = getServerTranslator(locale);
  const fmt = await botFormatters(user, locale);
  const time = fmt.time(slot);
  const date = fmt.dateShortSmart(slot);
  const dose =
    date === fmt.dateShortSmart(new Date())
      ? time
      : t("medications.intakeForm.timeOnDay", { time, date });
  const named = `${dose}: ${reply}`;
  // The hint on the second line goes first, then the end; the dose stays.
  return named.length <= CALLBACK_ANSWER_MAX
    ? named
    : named.split("\n")[0].slice(0, CALLBACK_ANSWER_MAX);
}
