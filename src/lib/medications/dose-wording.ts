/**
 * The unit `applications` in words, for readers that would show the stored
 * key, and back from words to the key when such a reader saves.
 *
 * Server only: it reads every message bundle.
 */
import { NBSP } from "@/lib/format/unit-join";
import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import { isUnmeasuredDose } from "./dose-units";
import { formatDose } from "./format-dose";

const LABEL_KEY = "medications.wizard.steps.step3.unit.applications";

/** `1 applications` in the reader's words; every other dose as stored. */
export function wordUnmeasuredDose<T extends string | null>(
  dose: T,
  locale: Locale,
): T | string {
  if (dose === null || !isUnmeasuredDose(dose)) return dose;
  return formatDose(dose, getServerTranslator(locale).t, locale);
}

/** Every way a bundle writes the unit: "Anwendung(en)" is three of them. */
const WORDS: ReadonlySet<string> = new Set(
  locales.flatMap((locale) => {
    const label = getServerTranslator(locale).t(LABEL_KEY).toLowerCase();
    return [label, label.replace(/\(.*\)/, ""), label.replace(/[()]/g, "")];
  }),
);

/**
 * The stored text for a dose a request names. An app that was sent
 * "1 Anwendung(en)" sends the same words back, so they are read as the unit
 * they stand for; any other text is stored as it came.
 */
export function storedDoseText(dose: string): string {
  const match = /^\s*(\d+(?:[.,]\d+)?)?\s*(\D+?)\s*$/u.exec(
    dose.replaceAll(NBSP, " "),
  );
  if (!match || !WORDS.has(match[2].toLowerCase())) return dose;
  const amount = match[1]?.replace(",", ".");
  return amount ? `${amount} applications` : "applications";
}
