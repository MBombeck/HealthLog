import { getNumberFormat } from "@/lib/intl/formatter-cache";

export const BYTE_UNITS = ["B", "KB", "MB", "GB"] as const;
export type ByteUnit = (typeof BYTE_UNITS)[number];

/** The languages that write the size symbols their own way. */
const LOCAL_SYMBOLS: Readonly<Record<string, Record<ByteUnit, string>>> = {
  fr: { B: "o", KB: "Ko", MB: "Mo", GB: "Go" },
  ru: { B: "Б", KB: "КБ", MB: "МБ", GB: "ГБ" },
};

/** "MB" as the reader's language writes it, for a field that carries its unit. */
export function byteUnitSymbol(unit: ByteUnit, locale: string): string {
  return LOCAL_SYMBOLS[locale.split("-")[0]]?.[unit] ?? unit;
}

/**
 * One spelling of a byte count for every surface: 0 B / 412 KB / 1.2 MB /
 * 2.4 GB, digits and symbol in the reader's
 * language ("1,2 MB" for a German reader, "1,2 Mo" for a French one).
 *
 * There used to be two: this module printed megabytes with two decimals and
 * no gigabyte step, the document vault printed one decimal up to gigabytes, so
 * the same backup read "1.25 MB" in the admin area and "1.2 MB" beside a
 * document. It takes the locale rather than a formatter object so the share
 * page, which renders on the server without the formatter hook, uses it too.
 */
export function formatBytes(bytes: number, locale: string): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${getNumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${byteUnitSymbol(BYTE_UNITS[unit], locale)}`;
}
