/**
 * The dates and weeks a text writes with more than one number: "21.–27.12.",
 * "Dec 21 to 27", "du 21 au 27 décembre", "KW 53". A single date is typed by
 * its month; the other end of a span has none, so it read as a reading no tool
 * had returned and a weekly table came out as "Dec 21–[…]".
 */
import type { Locale } from "@/lib/i18n/config";

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
/** What stands between the two ends, in the languages of the app. */
const TO = String.raw`\s*(?:[-–—~]|bis(?:\s+zum)?|t/m|(?:to|and|und|et|au|al|y|e|a|do|i|tot|en|по|и|ile|ila|ve)(?=\s))\s*`;

/**
 * Short month names, each language only its own: "set", "ago" and "sie" are
 * words in another. The full names and the English and German ones that read
 * the same everywhere are the caller's.
 */
const SHORT_MONTHS: Readonly<Partial<Record<Locale, string>>> = {
  de: "jän|mär|mrz|okt|dez",
  fr: "janv|févr|avr|juil|déc",
  es: "ene|abr|ago|set|dic",
  it: "gen|mag|giu|lug|ago|set|ott|dic",
  pl: "sty|lut|kwi|cze|lip|sie|wrz|paź|lis|gru",
  nl: "mrt|mei|okt",
  "pt-BR": "fev|abr|mai|ago|set|out|dez",
  ru: "янв|февр?|мар|апр|авг|сент?|окт|нояб?|дек",
};

/**
 * Turkish names its months behind the day only ("21 Temmuz"), so they are read
 * there alone: "aralık" is December and also "range", and "normal aralık
 * 12-16" is a value.
 */
export const DAY_FIRST_MONTHS =
  "ocak|şubat|mart|nisan|mayıs|haziran|temmuz|ağustos|eylül|ekim|kasım|aralık";
const SHORT_DAY_FIRST_MONTHS: Readonly<Partial<Record<Locale, string>>> = {
  tr: "oca|şub|mar|nis|may|haz|tem|ağu|eyl|eki|kas|ara",
};

const WEEK = String.raw`(?:0?[1-9]|[1-4]\d|5[0-3])(?:${TO}(?:0?[1-9]|[1-4]\d|5[0-3]))?(?![\p{L}\d]|[.,:/]\d)`;
/** Written like nothing but a week: "KW 53", "2026-W53", "53주차", "第53周". */
const NUMBERED_WEEK = new RegExp(
  String.raw`(?<!\p{L})(?:W|(?:KW|Kalenderwochen?)\s?)${WEEK}|(?<![\d.,])\d{1,2}(?:주차|周|\.\s?hafta\p{L}*|-я\s+недел[яюе](?!\p{L}))`,
  "gu",
);
/**
 * "Week 53" at the start of a line or cell, or behind "in". Elsewhere the word
 * and the number do not belong together: "this week 12 workouts".
 */
const NAMED_WEEK = new RegExp(
  String.raw`(?<=(?:^|\n|\|)[ \t*]*|(?<!\p{L})(?:in|for|from|since)\s)(?:weeks?|wochen?|semaines?|semanas?|settiman[ae]|tydzień|неделя)\s${WEEK}`,
  "giu",
);

/** The patterns, in the order they are taken. `unit` ends a value. */
export function dateSpanPatterns(
  locale: Locale,
  months: string,
  unit: string,
): RegExp[] {
  const own = SHORT_MONTHS[locale];
  const month = `(?:${months}${own ? `|${own}` : ""})`;
  const short = SHORT_DAY_FIRST_MONTHS[locale] ?? own;
  const monthBehind = `(?:${month}|${DAY_FIRST_MONTHS}${short ? `|${short}` : ""})`;
  const of = String.raw`\.?\s*(?:(?:de|di|del|d')\s*)?`;
  const edge = String.raw`(?![\p{L}\p{N}_])`;
  return [
    // "21.–27. Dezember", "21 au 27 décembre", "21-27 Dec".
    new RegExp(
      String.raw`(?<![\p{L}\d]|\d[.,])${DAY}\.?${TO}${DAY}${of}${monthBehind}${edge}`,
      "giu",
    ),
    // "Dec 21–27", "between December 21 and 27", and no value: "in May 12 to
    // 14 kg", "December 3 and 12 workouts".
    new RegExp(
      String.raw`(?<![\p{L}\d]|\d[.,]|(?<!\p{L})(?:in|im|en|em)\s+)(?:${month}\.?\s+${DAY}\s*(?:[-–—~]|to\s)\s*${DAY}|(?<=between\s+)${month}\s+${DAY}\s+and\s+${DAY})(?![\p{L}\d]|[.,:]\d|\s*${unit})`,
      "giu",
    ),
    // "28. Dez.", "3 janv."
    ...(short
      ? [
          new RegExp(
            String.raw`(?<![\p{L}\d]|\d[.,])${DAY}\.?\s+(?:de\s+)?(?:${short})${edge}`,
            "giu",
          ),
        ]
      : []),
    // "21.–27.12.", "28.12. - 3.1.2027": no value ends both parts in a point.
    new RegExp(
      String.raw`(?<![\d.,])${DAY}\.(?:${MONTH}\.)?(?:(?:19|20)?\d{2})?${TO}${DAY}\.${MONTH}\.(?:(?:19|20)?\d{2})?(?!\d|,\d)`,
      "giu",
    ),
    // "12월 21일~27일", "12月21日至27日".
    /(?<![\d.,])(?:0?[1-9]|1[0-2])[월月]\s*\d{1,2}[일日号]\s*(?:부터|[-–—~～至到])\s*(?:[12]\d|3[01]|0?[1-9])[일日号]/gu,
    NUMBERED_WEEK,
    NAMED_WEEK,
  ];
}
