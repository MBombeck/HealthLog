import { recordedPrecision } from "@/lib/format/recorded-number";
import type { Locale } from "@/lib/i18n/config";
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
