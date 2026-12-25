/**
 * The questionnaire text as the server and the tests read it: every language
 * at once, and the one answer to which wording an administration was given
 * in. A client surface loads one language through `./load.ts` instead.
 */
import { localeFromLanguageTag, type Locale } from "@/lib/i18n/config";

import {
  INSTRUMENT_ORDER,
  INSTRUMENTS,
  type InstrumentId,
} from "../instruments";
import { wordingLocale } from "../instrument-wording";
import { WORDING } from "./index";
import type { AssessmentWording, InstrumentWording } from "./types";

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

/** A shipped language whose entry still points at the English original. */
function readsEnglish(id: InstrumentId, locale: Locale): boolean {
  return WORDING[id][locale] === WORDING[id].en;
}

/**
 * The wording an administration was answered in, from what the reader saw:
 * their language's text, or the English original, which they switched to or
 * which their language still shows.
 */
export function presentedWording(
  id: InstrumentId,
  locale: string,
  englishOriginal: boolean,
): AssessmentWording {
  const resolved = localeFromLanguageTag(locale);
  if (resolved === "en") return "validated";
  if (englishOriginal || resolved === null || readsEnglish(id, resolved)) {
    return "original_en";
  }
  return WORDING[id][resolved].validated
    ? "validated"
    : "unvalidated_translation";
}

/**
 * One questionnaire as an app reads it: the registry's text and the
 * attribution its licence asks for, which an own translation needs as much
 * as a published one.
 */
type AttributedWording = InstrumentWording & { attribution: string };

/** Every questionnaire in one language, under the language the text is in. */
export interface WordingFile {
  language: Locale;
  instruments: Readonly<Record<InstrumentId, AttributedWording>>;
}

/**
 * The questionnaires as an app reads them. `language` is read off the text
 * rather than repeated from the request: a language whose entries point at
 * the English original (`./index.ts`) answers as English. One entry is enough
 * for that, so a language with some questionnaires still in English never
 * hands them out under its own name.
 */
export function wordingFile(locale: Locale): WordingFile {
  const language = INSTRUMENT_ORDER.some((id) => readsEnglish(id, locale))
    ? "en"
    : locale;
  const entry = (id: InstrumentId): AttributedWording => ({
    ...WORDING[id][language],
    attribution: INSTRUMENTS[id].attribution,
  });
  return {
    language,
    instruments: {
      PHQ9: entry("PHQ9"),
      GAD7: entry("GAD7"),
      WHO5: entry("WHO5"),
      SCI: entry("SCI"),
    },
  };
}
