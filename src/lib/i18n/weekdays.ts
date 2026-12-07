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
 * The seven weekdays from `firstDay` (the reader's week start, `useWeekStart`)
 * as picker options whose value is the ISO number as a string ("1" … "7").
 */
export function weekdayOptions(
  locale: Locale,
  width: WeekdayWidth,
  firstDay: IsoWeekday,
): { value: `${IsoWeekday}`; label: string }[] {
  return weekdayOrder(firstDay).map((day) => ({
    value: `${day}`,
    label: weekdayName(locale, day, width),
  }));
}

/**
 * Regions whose week does not start on Monday, from CLDR (`weekData`).
 * Used only where the engine has no `Intl.Locale.prototype.getWeekInfo()`
 * (or the older `weekInfo` getter); `weekdays.test.ts` checks the table
 * against the runtime's CLDR data.
 */
const SUNDAY_REGIONS = new Set(
  (
    "AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN IS JM JP " +
    "KE KH KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH " +
    "TT TW UM US VE VI WS YE ZA ZW"
  ).split(" "),
);
const SATURDAY_REGIONS = new Set(
  "AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY".split(" "),
);

function regionOf(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag).region;
  } catch {
    return undefined;
  }
}

/**
 * The first day of the week for a BCP-47 tag that names a region
 * ("en-US" Sunday, "en-GB" Monday). A tag without a region ("en", "de")
 * says nothing about the week, since a language is spoken where weeks
 * start on different days, so it keeps Monday, the app's week everywhere
 * before. Region-bearing tags come from the browser (`useWeekStart`).
 * An account's own choice wins over the region: `resolveWeekStart` in
 * `src/lib/week-start.ts`.
 */
export function weekStartFor(tag: string | null | undefined): IsoWeekday {
  const region = tag ? regionOf(tag) : undefined;
  if (!region) return 1;
  const intl = new Intl.Locale(`und-${region}`) as Intl.Locale & {
    getWeekInfo?: () => { firstDay: number };
    weekInfo?: { firstDay: number };
  };
  const firstDay = (intl.getWeekInfo?.() ?? intl.weekInfo)?.firstDay;
  if (firstDay && firstDay >= 1 && firstDay <= 7) return firstDay as IsoWeekday;
  if (SUNDAY_REGIONS.has(region)) return 7;
  if (SATURDAY_REGIONS.has(region)) return 6;
  return 1;
}

/** The first of `tags` (the browser's `navigator.languages`) that names a region decides; none keeps Monday. */
export function weekStartForTags(tags: readonly string[]): IsoWeekday {
  const withRegion = tags.find((tag) => regionOf(tag));
  return weekStartFor(withRegion);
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
export function dayPickerWeekStart(
  firstDay: IsoWeekday,
): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return (firstDay % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
}
