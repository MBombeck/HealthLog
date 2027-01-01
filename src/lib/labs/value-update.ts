import { recordedPrecision } from "@/lib/format/recorded-number";
import type { Locale } from "@/lib/i18n/config";
import { unitNotStated } from "@/lib/labs/dimensionless";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { formatDecimalEntry } from "@/lib/measurements/entry-units";

/**
 * What the value field opens with: the digits every lab surface shows for the
 * reading, in the reader's notation; empty for a text result.
 */
export function valueEditSeed(
  reading: { value: number | null; sourceValue?: number | null },
  locale: Locale,
): string {
  if (reading.value === null) return "";
  const { value } = recordedPrecision(reading.value, reading.sourceValue);
  return formatDecimalEntry(value, locale);
}

/**
 * A number with the unit it was typed in. The marker may have been given
 * another unit since the form opened; the server then converts a new reading
 * and refuses an edit, rather than storing the number in the new unit. A
 * marker that has no unit yet states none.
 */
export function numberTypedIn(value: number | null, unit?: string | null) {
  return unit ? { value, unit } : { value };
}

/** The same for a text result: a bound ("<0.5") is a number in that unit. */
export function textTypedIn(valueText: string, unit?: string | null) {
  return unit ? { valueText, unit } : { valueText };
}

/** Whether an edit asks for the unit: a number stored without one. */
export function asksForUnit(
  reading: { value: number | null; unit: string } | undefined,
  markerUnit: string | undefined,
): boolean {
  if (!reading || reading.value === null || markerUnit === undefined) {
    return false;
  }
  return unitNotStated(reading.unit, { unit: markerUnit });
}

/**
 * The numbers that are in `unit`, which a strip or a chart states once for all
 * of them. One in another unit, or without any, is left to the lists.
 */
export function numbersInUnit<T extends { value: number | null; unit: string }>(
  readings: readonly T[],
  unit?: string,
): T[] {
  return readings.filter(
    (r) => r.value !== null && sameLabUnit(r.unit, unit ?? r.unit),
  );
}

/**
 * The same for an edit: nothing for an untouched value (null), except the unit
 * of a reading stored without one (`unitMissing`), which the edit then names.
 */
export function editedNumber(
  value: number | null,
  unitMissing: boolean,
  unit: string | null,
) {
  const stated = unit?.trim();
  if (value !== null) return numberTypedIn(value, stated);
  return unitMissing ? { unit: stated } : {};
}

/**
 * What the edit PUT sends for the value. A field the person did not touch is
 * omitted (`undefined`), so the stored full-precision number stays as it is and
 * a converted reading keeps its "converted from" record: sending the rounded
 * start value back would both lose precision and read to the server as a new
 * number. A changed field sends the parsed number.
 */
export function resolveValueForUpdate(args: {
  seed: string;
  editorValue: string;
  parsed: number;
}): number | undefined {
  return args.editorValue.trim() === args.seed.trim() ? undefined : args.parsed;
}
