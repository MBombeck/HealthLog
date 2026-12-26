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

/** The words builds before the plural forms sent. */
const EARLIER_WORDS = [
  "anwendung(en)",
  "application(s)",
  "aplicación(es)",
  "applicazione/i",
  "toepassing(en)",
  "aplikacja/e",
  "aplicação(ões)",
];

/** Every form each language has for the unit; 1, 2, 5 and 1.5 reach them all. */
const WORDS: ReadonlySet<string> = new Set([
  ...EARLIER_WORDS,
  ...locales.flatMap((locale) =>
    [1, 2, 5, 1.5].map((count) =>
      getServerTranslator(locale).t(LABEL_KEY, { count }).toLowerCase(),
    ),
  ),
]);

const unspaced = (text: string) => text.replace(/\s+/g, "");

/**
 * The stored text for a dose a request names. An app that was sent
 * "2 Anwendungen" sends the same words back, so they are read as the unit
 * they stand for; any other text is stored as it came. An edit passes what is
 * stored as `kept`: a text sent back unchanged is nobody's new dose, and
 * reading it as the unit would take the supply count off a medication whose
 * dose was typed as "1 Anwendung" before the unit existed. A form that splits
 * amount and unit sends "1Anwendung" back with a space, so a new spacing of
 * these words is no change either.
 */
export function storedDoseText(
  dose: string,
  kept: readonly (string | null)[] = [],
): string {
  if (kept.includes(dose)) return dose;
  const match = /^\s*(\d+(?:[.,]\d+)?)?\s*(\D+?)\s*$/u.exec(
    dose.replaceAll(NBSP, " "),
  );
  if (!match || !WORDS.has(match[2].toLowerCase())) return dose;
  const amount = match[1]?.replace(",", ".");
  const unit = amount ? `${amount} applications` : "applications";
  if (kept.includes(unit)) return unit;
  const sent = unspaced(dose);
  return kept.find((text) => text !== null && unspaced(text) === sent) ?? unit;
}
