/**
 * The admin's manual reminder check, sending one dose's reminder: the
 * worker's own words, in the language of the person whose dose it is, not of
 * the admin running the check.
 */
import type {
  DateFormatPreference,
  TimeFormatPreference,
} from "@/generated/prisma/client";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { getPhaseMessage, slotClock } from "@/lib/jobs/reminder-phases";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { dispatchNotification } from "@/lib/notifications/dispatcher";

export async function sendDoseReminder(dose: {
  medication: { id: string; name: string };
  slotDose: SlotDose | null;
  recipient: {
    id: string;
    locale: string | null;
    timeFormat: TimeFormatPreference;
    dateFormat: DateFormatPreference;
  };
  timeZone: string;
  slotInstant: Date;
  missed: boolean;
  minutesOverdue: number;
}): Promise<void> {
  const { medication, recipient } = dose;
  const clock = slotClock(dose.slotInstant, dose.timeZone, recipient);
  const render = (locale: Locale) =>
    getPhaseMessage(
      dose.missed ? "RED" : "ORANGE",
      medication.name,
      dose.slotDose,
      clock(locale),
      -dose.minutesOverdue,
      locale,
    );
  await dispatchNotification({
    userId: recipient.id,
    eventType: "MEDICATION_REMINDER",
    ...render(coerceLocale(recipient.locale)),
    renderForRecipient: render,
    metadata: { medicationId: medication.id },
  });
}
