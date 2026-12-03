/**
 * Weekday names and the first day of the week, for every surface that
 * shows them.
 *
 * Names come from `Intl.DateTimeFormat` in the UI language, never from a
 * hand-kept array or an i18n key: a hand-kept list drifts ("Mo Tu We" in
 * English, German "Mi." leaking into an English page) and every locale has
 * to repeat it. `weekday-name-source-guard.test.ts` keeps it that way.
 *
 * Widths:
 *   - "short"  ("Mon", "Di.")  is the default for labels, chips and headers.
 *   - "narrow" ("M", "T")      repeats letters (T/T, S/S in English); use it
 *     only where every column also carries the full name for assistive tech.
 *   - "long"   ("Monday")      for aria-labels, tooltips and sentences.
 *
 * Weekdays are ISO numbered: 1 = Monday … 7 = Sunday.
 */

import type { Locale } from "./config";
import { resolveIntlLocale } from "@/lib/format-locale";
import { getDateTimeFormat } from "@/lib/intl/formatter-cache";

export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type WeekdayWidth = "long" | "short" | "narrow";

/** Monday … Sunday. */
export const ISO_WEEKDAYS: readonly IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

/** The name of one ISO weekday in the UI language. */
export function weekdayName(
  locale: Locale,
  weekday: IsoWeekday,
  width: WeekdayWidth,
): string {
  // 2024-01-01 was a Monday, so 2024-01-0N is ISO weekday N.
  return getDateTimeFormat(resolveIntlLocale(locale), {
    weekday: width,
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2024, 0, weekday)));
}

/**
 * The seven weekdays, Monday first, as picker options whose value is the
 * ISO number as a string ("1" … "7").
 */
export function weekdayOptions(
  locale: Locale,
  width: WeekdayWidth,
): { value: `${IsoWeekday}`; label: string }[] {
  return ISO_WEEKDAYS.map((day) => ({
    value: `${day}`,
    label: weekdayName(locale, day, width),
  }));
}

/**
 * The first day of the week for the UI language, as CLDR has it for the
 * language's region (`resolveIntlLocale`): Sunday for en-US, pt-BR and
 * ko-KR, Monday for the others. A fixed table rather than
 * `Intl.Locale.prototype.getWeekInfo()`, which not every engine ships, so
 * the server render and every browser agree; `weekdays.test.ts` checks the
 * table against the runtime's CLDR data wherever it has it.
 */
const WEEK_START: Record<Locale, IsoWeekday> = {
  de: 1,
  en: 7,
  fr: 1,
  es: 1,
  it: 1,
  pl: 1,
  ko: 7,
  nl: 1,
  "pt-BR": 7,
  ru: 1,
};

export function weekStartFor(locale: Locale): IsoWeekday {
  return WEEK_START[locale] ?? 1;
}

/** The seven ISO weekdays in display order, starting at `firstDay`. */
export function weekdayOrder(firstDay: IsoWeekday): IsoWeekday[] {
  return ISO_WEEKDAYS.map(
    (_, i) => (((firstDay - 1 + i) % 7) + 1) as IsoWeekday,
  );
}

/** The ISO weekday of a JS `getDay()` / `getUTCDay()` value (0 = Sunday). */
export function isoWeekdayOf(jsDay: number): IsoWeekday {
  return (jsDay === 0 ? 7 : jsDay) as IsoWeekday;
}

/** react-day-picker / date-fns `weekStartsOn` (0 = Sunday … 6 = Saturday). */
export function dayPickerWeekStart(locale: Locale): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return (weekStartFor(locale) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}
