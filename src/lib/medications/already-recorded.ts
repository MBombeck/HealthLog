/**
 * What a person reads when the dose they record is already there: the time of
 * the recorded take. With two plans for one medication a second take within
 * two hours is not stored, so somebody who really took another tablet has to
 * see which take the answer speaks of. One wording for the page and Telegram.
 *
 * Client-safe: no server imports.
 */

import { doseTranslator } from "@/lib/medications/dose-state/terms";

type Translator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** The reader's clock and calendar, in their own zone. */
export interface RecordedTimeFormat {
  /** `Formatters.time` */
  formatTime: (at: Date) => string;
  /** `Formatters.dateShortSmart` */
  formatDay: (at: Date) => string;
}

/**
 * "Ramipril is already recorded as taken, 08:02", with the day when the take
 * was not today. Null when the answer names no time: the caller then says so
 * without one, never with a guess. A cream is applied: name `deliveryForm`
 * where `t` does not already speak of this one medication.
 */
export function alreadyRecordedAt(
  input: {
    t: Translator;
    name: string;
    deliveryForm?: string | null;
    takenAt: Date | string | null | undefined;
    now?: Date;
  } & RecordedTimeFormat,
): string | null {
  const { t, name, formatTime, formatDay } = input;
  const takenAt = input.takenAt ? new Date(input.takenAt) : null;
  if (!takenAt || Number.isNaN(takenAt.getTime())) return null;
  const time = formatTime(takenAt);
  const date = formatDay(takenAt);
  const when =
    date === formatDay(input.now ?? new Date())
      ? time
      : t("medications.intakeForm.timeOnDay", { time, date });
  return doseTranslator(t, input.deliveryForm)(
    "medications.alreadyRecorded.taken",
    { name, when },
  );
}
