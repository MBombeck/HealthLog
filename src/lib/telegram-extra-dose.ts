/**
 * The bot's answer to a take it stored as an extra dose, in the words of the
 * page. "Recorded as taken" alone reads as if the dose of the plan were
 * answered, and the next reminder for it comes as a surprise.
 */
import type { Locale } from "@/lib/i18n/config";
import { prisma } from "@/lib/db";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import { openDosesFor } from "@/lib/medications/dose-state/open-doses";
import { doseTranslator } from "@/lib/medications/dose-state/terms";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import {
  CALLBACK_ANSWER_MAX,
  botFormatters,
} from "@/lib/telegram-already-recorded";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

/**
 * Says that the take is an extra dose and names the doses still open, the
 * earliest first and each one whole, as far as the answer may be long. Null for
 * a medication without a plan, whose doses are all taken as needed, and for a
 * take the history places on a dose after all: the usual answer stands. Read
 * after the write, so a dose the take did answer is not named.
 */
export async function extraDoseReply(input: {
  user: { id: string; timezone: string | null };
  locale: Locale;
  medication: { id: string; name: string } & Parameters<
    typeof shownDeliveryForm
  >[0];
  /** The row the take was stored on. */
  eventId: string;
  takenAt: Date;
}): Promise<string | null> {
  const { user, locale, medication, eventId, takenAt } = input;
  const planned = await prisma.medication.findFirst({
    where: { id: medication.id, userId: user.id },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  const hasPlan =
    planned &&
    !planned.asNeeded &&
    planned.schedules.some((s) => s.scheduleType !== "PRN");
  if (!hasPlan) return null;
  const ledger = await loadDoseLedger({
    medication: planned,
    userId: user.id,
    userTz: user.timezone || DEFAULT_TIMEZONE,
    from: new Date(takenAt.getTime() - OVERDUE_LOOKBACK_MS),
    to: takenAt,
    now: takenAt,
  });
  const isExtra = ledger.rows.some(
    (row) => row.kind === "ad_hoc" && row.intake?.id === eventId,
  );
  if (!isExtra) return null;
  const open = openDosesFor(
    ledger,
    planned,
    { from: takenAt, to: takenAt },
    takenAt,
  );

  const { t } = getServerTranslator(locale);
  const fmt = await botFormatters(user, locale);
  const today = fmt.dateShortSmart(takenAt);
  let reply = doseTranslator(t, shownDeliveryForm(medication))(
    "medications.intakeToastExtra",
    { name: medication.name, time: fmt.time(takenAt) },
  );
  if (reply.length > CALLBACK_ANSWER_MAX) return null;
  for (const { at } of open) {
    const time = fmt.time(at);
    const date = fmt.dateShortSmart(at);
    const slot =
      date === today
        ? time
        : t("medications.intakeForm.timeOnDay", { time, date });
    const longer = `${reply}\n${t("telegram.doseStillOpen", { slot })}`;
    if (longer.length > CALLBACK_ANSWER_MAX) break;
    reply = longer;
  }
  return reply;
}
