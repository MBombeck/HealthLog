/**
 * What a person reads when the dose they record is already there: the time of
 * the recorded take. With two plans for one medication a second take within
 * two hours is not stored, so somebody who really took another tablet has to
 * see which take the answer speaks of. One wording for the page and Telegram.
 *
 * Client-safe: no server imports.
 */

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
 * "Ramipril was already recorded at 08:02", with the day when the take was
 * not today. Null when the answer names no time: the caller then says so
 * without one, never with a guess.
 */
export function alreadyRecordedAt(
  input: {
    t: Translator;
    name: string;
    takenAt: Date | string | null | undefined;
    now?: Date;
  } & RecordedTimeFormat,
): string | null {
  const { t, name, formatTime, formatDay } = input;
  const takenAt = input.takenAt ? new Date(input.takenAt) : null;
  if (!takenAt || Number.isNaN(takenAt.getTime())) return null;
  const time = formatTime(takenAt);
  const date = formatDay(takenAt);
  return date === formatDay(input.now ?? new Date())
    ? t("medications.alreadyRecorded.today", { name, time })
    : t("medications.alreadyRecorded.onDay", { name, date, time });
}
