/**
 * The questionnaire text as the server and the tests read it: every language
 * at once, and the one answer to which wording an administration was given
 * in. A client surface loads one language through `./load.ts` instead.
 */
import { localeFromLanguageTag, type Locale } from "@/lib/i18n/config";

import { INSTRUMENT_ORDER, type InstrumentId } from "../instruments";
import { wordingLocale } from "../instrument-wording";
import { WORDING } from "./index";
import type {
  AssessmentWording,
  InstrumentWording,
  LocaleWording,
} from "./types";

/**
 * The instrument's text for a reader of `locale`. A language the app does
 * not ship reads the English original.
 */
export function wordingFor(
  id: InstrumentId,
  locale: string,
): InstrumentWording {
  return WORDING[id][wordingLocale(locale)];
}

/**
 * The wording an administration was answered in, from what the reader saw:
 * their language's text, or the English original they switched to.
 */
export function presentedWording(
  id: InstrumentId,
  locale: string,
  englishOriginal: boolean,
): AssessmentWording {
  const resolved = localeFromLanguageTag(locale);
  if (resolved === "en") return "validated";
  if (englishOriginal || resolved === null) return "original_en";
  return WORDING[id][resolved].validated
    ? "validated"
    : "unvalidated_translation";
}

/** Every questionnaire in one language, under the language the text is in. */
export interface WordingFile {
  language: Locale;
  instruments: LocaleWording;
}

function textOf(locale: Locale): LocaleWording {
  return {
    PHQ9: WORDING.PHQ9[locale],
    GAD7: WORDING.GAD7[locale],
    WHO5: WORDING.WHO5[locale],
    SCI: WORDING.SCI[locale],
  };
}

/**
 * The questionnaires as an app reads them. `language` is read off the text
 * rather than repeated from the request: a language whose entries point at
 * the English original (`./index.ts`) answers as English. One entry is enough
 * for that, so a language with some questionnaires still in English never
 * hands them out under its own name.
 */
export function wordingFile(locale: Locale): WordingFile {
  const readsEnglish = INSTRUMENT_ORDER.some(
    (id) => WORDING[id][locale] === WORDING[id].en,
  );
  const language = readsEnglish ? "en" : locale;
  return { language, instruments: textOf(language) };
}
