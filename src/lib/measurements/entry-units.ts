/**
 * Where the entry form asks for one unit and the column stores another.
 *
 * This is not the metric/imperial display transform in `display-transform.ts`:
 * that one follows a preference and is the identity for anyone on metric. This
 * one holds regardless of preference, because the storage unit was chosen for
 * the sync sources rather than for the person typing.
 *
 * Sleep is the case. `SLEEP_DURATION` is stored in minutes — every provider
 * delivers minutes, and a per-stage segment is only a few of them — while a
 * person logging a night by hand thinks in hours and the field says so. The
 * form sent the typed number straight through, so a night entered as 7.5 was
 * stored as seven and a half MINUTES and read back on the list as eight
 * minutes of sleep. Nothing rejected it: seven and a half minutes is inside
 * the column's plausibility band, because a single sleep STAGE really can be
 * that short.
 *
 * The storage unit stays minutes. The conversion belongs at the entry
 * boundary, in one place, so a second surface that starts taking sleep by hand
 * has one answer to reach for rather than its own.
 *
 * Only the direction that exists is here. An inverse and a "does this type
 * convert" predicate shipped alongside it at first, written for an editing
 * surface that does not exist and has no ticket; they were nothing but two
 * more things to keep true. The git history holds them if that surface ever
 * arrives.
 */

import type { DurationFieldUnit } from "./parse-duration";
import { formatDecimal } from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";
import { parseLocaleNumber, type DecimalMark } from "@/lib/import/csv-values";
import { ownValue } from "@/lib/own-key";

export const MINUTES_PER_HOUR = 60;

/**
 * Types whose entry field asks for a duration, and the unit it asks in. Such a
 * field reads `7:30` and `7h 30m` as well as a decimal (`parseDurationEntry`).
 */
const DURATION_ENTRY_UNIT: Readonly<Record<string, DurationFieldUnit>> = {
  SLEEP_DURATION: "h",
};

/** The duration unit a type's entry field asks in, or null for a plain number. */
export function durationEntryUnit(type: string): DurationFieldUnit | null {
  return ownValue(DURATION_ENTRY_UNIT, type) ?? null;
}

/**
 * Entry unit → canonical unit multiplier, per measurement type. A type absent
 * from this table enters in the unit it is stored in.
 */
const ENTRY_TO_CANONICAL_FACTOR: Readonly<Record<string, number>> = {
  SLEEP_DURATION: MINUTES_PER_HOUR,
};

/**
 * Convert a value as typed in the entry form to the unit the column stores.
 *
 * The result is rounded to the nearest whole canonical unit for a converted
 * type: 7.3 hours is 438 minutes, and floating-point multiplication would
 * otherwise store 437.99999999999994 for it. An unconverted type is returned
 * untouched, so no existing metric changes shape.
 */
export function entryValueToCanonical(type: string, entered: number): number {
  const factor = ownValue(ENTRY_TO_CANONICAL_FACTOR, type);
  if (factor === undefined || !Number.isFinite(entered)) return entered;
  return Math.round(entered * factor);
}

/** Types counted in whole things, where one separator can only group. */
const WHOLE_NUMBER_TYPES: ReadonlySet<string> = new Set([
  "ACTIVITY_STEPS",
  "FLIGHTS_CLIMBED",
]);

/**
 * Read a number out of an entry field, in the reader's own notation.
 *
 * "7,5" and "7.5" both read as seven and a half in every language, and a
 * number grouped the reader's way ("1.234,5" in German) reads as grouped. A
 * single group is refused rather than guessed: "250.000" typed in German means
 * a quarter of a million, and reading it as 250 stores a wrong value that looks
 * accepted. A `whole` field has no decimals, so there the same shape can only
 * be a group and reads as one ("10.000" steps).
 *
 * Returns `null` for anything that is not a number, an empty field included;
 * use `readOptionalDecimal` where an empty field clears a stored value.
 */
export function parseDecimalEntry(
  raw: string,
  locale: Locale,
  { whole = false }: { whole?: boolean } = {},
): number | null {
  // A separator still waiting for its decimals ("5,") is the number before it.
  let text = raw.trim().replace(/(\d)[.,]$/, "$1");
  // A space only ever groups; anywhere else it is a typo.
  if (/^[+-]?\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?$/.test(text)) {
    text = text.replace(/\s/g, "");
  }
  if (/\s/.test(text)) return null;
  // A leading zero never opens a group, so this is a decimal in every language.
  if (/^[+-]?0?[.,]\d+$/.test(text)) return Number(text.replace(",", "."));
  if (whole && /^[+-]?\d{1,3}([.,])\d{3}(?:\1\d{3})*$/.test(text)) {
    return Number(text.replace(/[.,]/g, ""));
  }
  const read = parseLocaleNumber(text, decimalMark(locale));
  return read.ok ? read.value : null;
}

/** `parseDecimalEntry` for a measurement type: a count reads as whole. */
export function parseEntryOfType(
  type: string,
  raw: string,
  locale: Locale,
): number | null {
  const whole = WHOLE_NUMBER_TYPES.has(type);
  return parseDecimalEntry(raw, locale, { whole });
}

/**
 * The same reading for a field that may stay empty: `null` for empty and
 * `undefined` for text that is not a number, so a typo is refused at the
 * field instead of clearing what is stored.
 */
export function readOptionalDecimal(
  raw: string,
  locale: Locale,
  options?: { whole?: boolean },
): number | null | undefined {
  if (raw.trim() === "") return null;
  return parseDecimalEntry(raw, locale, options) ?? undefined;
}

/**
 * The two ends of a typed range, either of them optional, or what is wrong
 * with them: `unreadable` text, or the ends the wrong way round.
 */
export function readRangeEntry(
  lower: string,
  upper: string,
  locale: Locale,
): { low: number | null; high: number | null } | "unreadable" | "order" {
  const low = readOptionalDecimal(lower, locale);
  const high = readOptionalDecimal(upper, locale);
  if (low === undefined || high === undefined) return "unreadable";
  return low !== null && high !== null && low > high ? "order" : { low, high };
}

/**
 * The text an entry field opens a stored number with: the reader's decimal
 * mark, no grouping, every stored digit, and nothing for no number.
 * `parseDecimalEntry` reads it back unchanged.
 */
export function formatDecimalEntry(
  value: number | null | undefined,
  locale: Locale,
): string {
  return value == null ? "" : formatDecimal(value, locale, 20);
}

function decimalMark(locale: Locale): DecimalMark {
  return formatDecimal(1.5, locale, 1).includes(",") ? "comma" : "dot";
}
