/**
 * How a number is written in model prose, in the reader's language: the one
 * tokenizer every prose number check reads (the Coach's grounding, the daily
 * briefing's number check). Dates, clock times, bare years, ordinals and list
 * markers are typed benign and never graded; thousands groups, decimal
 * separators and ranges are read the way the language writes them.
 */
import { isLength, type TimeFigure } from "@/lib/ai/clock-or-duration";
import { DAY_FIRST_MONTHS, dateSpanPatterns } from "@/lib/ai/prose-date-spans";
import { tableCellAround } from "@/lib/ai/prose-table-cells";
import { DECIMAL_POINT_LOCALES, type Locale } from "@/lib/i18n/config";

/* ──────────────────────────────────────────────────────────────────────────
 * Kinds — the unit family a figure belongs to. Kind scoping is what stops a
 * fabricated systolic grounding against a numerically-nearby weight or a step
 * count. An entry / token with an unknown kind is `null` (unkinded) and matches
 * magnitude-only (exact / ±2%), never with the widening normal forms — so
 * kinding is a monotone tightening path: every kind added strictly improves
 * precision, never widens.
 * ────────────────────────────────────────────────────────────────────────── */
export type NumKind =
  | "mass"
  | "pressure"
  | "pulse"
  | "percent"
  | "duration"
  | "count"
  | "glucose"
  | "dose";

/* ──────────────────────────────────────────────────────────────────────────
 * Unit vocabulary.
 *
 * The reply is written in the READER's language, and this bank was English.
 * The symbols carry most traffic and are language-neutral ("kg", "mmHg",
 * "bpm", "mg/dL"), but the spelled-out words are not: "7,4 Stunden", "10 000
 * pas" and "45 minuti" all fell through unkinded. An unkinded token clears the
 * kind gate against EVERY entry, so a fabricated duration could ground itself
 * against a numerically nearby weight. The failure is silent and it points the
 * wrong way — the guard gets looser, never noisier.
 *
 * These are unit nouns, not app labels, so there is nothing in the bundles to
 * derive them from. What IS fixed structurally is the duplication: the same
 * vocabulary used to be written out three times (this classifier, the range
 * pass's trailing unit, the measurement pass's suffix) and the three had
 * already drifted — only one of them knew about "%". One list now feeds all
 * three, so a unit added here is understood in every position it can appear.
 * ────────────────────────────────────────────────────────────────────────── */

const HOUR_WORDS: readonly string[] = [
  "h",
  "hr",
  "hrs",
  "std",
  "hour",
  "hours",
  "stunde",
  "stunden",
  "heure",
  "heures",
  "hora",
  "horas",
  "ora",
  "ore",
  "godz",
  "godzina",
  "godziny",
  "godzin",
  "uur",
  "ч",
  "час",
  "часа",
  "часов",
  "saat",
  "saate",
  "saati",
  "saatin",
  "saatte",
  "saatten",
  "saatle",
  "saatlik",
  "saattir",
  "sa",
  "시간",
  "小时",
  "个小时",
];

const MINUTE_WORDS: readonly string[] = [
  "m",
  "min",
  "mins",
  "minute",
  "minutes",
  "minuten",
  "minuut",
  "minuto",
  "minutos",
  "minuti",
  "minut",
  "minuta",
  "minuty",
  "мин",
  "минута",
  "минуты",
  "минуту",
  "минут",
  "dakika",
  "dakikaya",
  "dakikayı",
  "dakikanın",
  "dakikada",
  "dakikadan",
  "dakikayla",
  "dakikalık",
  "dakikadır",
  "dk",
  "분",
  "分钟",
];

/** Every unit token the tokenizer recognises, grouped by the kind it implies. */
const UNIT_WORDS: Readonly<Record<NumKind, readonly string[]>> = {
  mass: [
    "kg",
    "kgs",
    "kilogram",
    "kilograms",
    "kilogramm",
    "kilogramme",
    "kilogrammes",
    "kilogrammen",
    "kilogramo",
    "kilogramos",
    "chilogrammi",
    "chilogrammo",
    "kilogramy",
    "kilogramow",
    "kilo",
    "lb",
    "lbs",
    "pound",
    "pounds",
    "livre",
    "livres",
    "libra",
    "libras",
    "quilo",
    "quilos",
    "quilograma",
    "quilogramas",
    "funt",
    "funty",
    "kiloya",
    "kiloyu",
    "kiloda",
    "kilodan",
    "kiloluk",
    "kilodur",
  ],
  pressure: ["mmhg"],
  pulse: ["bpm", "atım", "atıma", "atımı", "atımdan", "vuruş"],
  percent: [
    "%",
    "percent",
    "percentage",
    "per cent",
    "prozent",
    "pour cent",
    "pourcent",
    "por ciento",
    "por cento",
    "porciento",
    "per cento",
    "procent",
  ],
  duration: [...HOUR_WORDS, ...MINUTE_WORDS],
  count: [
    "step",
    "steps",
    "schritt",
    "schritte",
    "pas",
    "paso",
    "pasos",
    "passo",
    "passi",
    "passos",
    "krok",
    "kroki",
    "krokow",
    "adım",
    "adıma",
    "adımı",
    "adımın",
    "adımda",
    "adımdan",
    "adımla",
    "adımlık",
    "adımdır",
  ],
  glucose: ["mg/dl", "mmol/l", "mgdl", "mmoll"],
  dose: [],
};

/** Unit token in the classifier's normal form → its kind. */
const UNIT_KIND_BY_TOKEN: ReadonlyMap<string, NumKind> = new Map(
  (Object.entries(UNIT_WORDS) as [NumKind, readonly string[]][]).flatMap(
    ([kind, words]) =>
      words.map(
        (word) => [word.replace(/\s+/g, ""), kind] as [string, NumKind],
      ),
  ),
);

/**
 * The unit alternation the tokenizer splices into its patterns, longest first
 * so "minutes" is preferred over "minute" and "hours" over "hour". Regex
 * metacharacters are escaped, which matters for "%" and the "mg/dl" slash.
 */
function alternation(words: readonly string[]): string {
  return words
    .slice()
    .sort((a, b) => b.length - a.length)
    .map((word) =>
      word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/ /g, "\\s+"),
    )
    .join("|");
}

/** Korean and Chinese write the next word straight after a unit. */
const UNSPACED_SCRIPT = /[\p{sc=Hangul}\p{sc=Han}]/u;

/**
 * An alternation that ends where the unit does: no letter or digit may follow,
 * except after a Korean or Chinese one. `\b` cannot say this, it knows ASCII
 * letters only. "kg/m²" is not a mass, so no unit ends before "/m²". For
 * patterns with the `u` flag.
 */
function unitPattern(words: readonly string[]): string {
  const unspaced = words.filter((word) => UNSPACED_SCRIPT.test(word));
  const spaced = words.filter((word) => !UNSPACED_SCRIPT.test(word));
  const ended = String.raw`(?:${alternation(spaced)})(?![\p{L}\p{N}_]|\s?/\s?m[²2])`;
  return unspaced.length > 0
    ? `(?:${ended}|${alternation(unspaced)})`
    : `(?:${ended})`;
}

const UNIT = unitPattern(Object.values(UNIT_WORDS).flat());
const HOURS = unitPattern(HOUR_WORDS);
const MINUTES = unitPattern(MINUTE_WORDS);

/** The percent words alone, for the pass that types a percent before a unit. */
const PERCENT_ALTERNATION: string = alternation(UNIT_WORDS.percent);

/**
 * Units whose values never run into the thousands. A space-separated pair in
 * front of one is a count and a value ("4 120 mmHg readings"), not a
 * thousands group.
 */
const SMALL_VALUE_UNIT_ALTERNATION: string = alternation([
  ...UNIT_WORDS.pressure,
  ...UNIT_WORDS.pulse,
  ...UNIT_WORDS.percent,
  ...UNIT_WORDS.mass,
  ...UNIT_WORDS.glucose,
]);

/**
 * Units outside the bank that still make the number in front of them a value:
 * energy, volume, doses and further step words, whose daily figures run
 * through 1900 to 2099. For the year pass alone, so they need no kind.
 */
const FURTHER_UNITS: string = [
  String.raw`kcals?|cals?|k?calorie[sën]*|calor[ií]as?|kalorien|kalori[iea]?|kj|kilojoules?`,
  String.raw`ml|dl|µg|μg|mcg|ug|mg|g|iu|ie|ui|ms|met(?:er|re)s?|mètres?|metros?|metri|metr(?:ów|y)|gram|mililitre|litre|metre`,
  String.raw`schritten|stap(?:pen)?|kroków`,
  String.raw`ккал|кдж|калори[йяи]|шаг(?:а|ов|и)?|мк?г|мл|метр(?:а|ов)?`,
].join("|");

/** The same for the languages that write no space or boundary after a unit. */
const UNSPACED_UNITS =
  "걸음|킬로칼로리|칼로리|밀리리터|步|千卡|大卡|卡路里|毫升|毫克";

/**
 * A year standing alone: 19xx / 20xx, not part of a larger number or a decimal
 * (a trailing sentence comma or period is fine), and with no unit behind it or
 * behind the other end of its range. "1987 steps" and "2050 to 2100 kcal" are
 * figures, "in 2026" is a year. The other end has four digits or more: in
 * "83.6 kg in 2025 to 82.4 kg" the year ends no range.
 */
const BARE_YEAR = new RegExp(
  String.raw`(?<![\d.,])(?:19|20)\d{2}(?!\d|[.,]\d)(?!(?:\s*(?:-|–|—|to|and|bis|und|à|et|a|y|e|do|tot|en|до|и|ile|ila|ve|到|至)\s*(?:\d{4,}|\d{1,3}(?:[.,\s]\d{3})+)(?!\d))?[\s-]*(?:${UNIT}|(?:${FURTHER_UNITS})(?![\p{L}\p{N}])|${UNSPACED_UNITS}))`,
  "giu",
);

/**
 * Test seam: the guard suite asserts each kind's bank is non-empty and that
 * every entry classifies back to its own kind, so a typo cannot silently
 * unkind a unit.
 */
export function unitWordBank(): Readonly<Record<NumKind, readonly string[]>> {
  return UNIT_WORDS;
}

/** Resolve a kind from a unit suffix the prose attaches to a number. */
export function unitToKind(unitRaw: string): NumKind | null {
  const u = unitRaw.toLowerCase().replace(/\s+/g, "");
  // "percent." — the tokenizer can hand back a trailing sentence period.
  return (
    UNIT_KIND_BY_TOKEN.get(u) ??
    UNIT_KIND_BY_TOKEN.get(u.replace(/\.$/, "")) ??
    null
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * Typed tokenizer — classify each prose number before grading. Benign types
 * (date / time / year / ordinal / list marker) are dropped; magnitudes
 * (percent / measurement / count / range endpoint / plain) are returned for
 * grading with their unit-derived kind.
 * ────────────────────────────────────────────────────────────────────────── */

export interface ProseMagnitude {
  value: number;
  raw: string;
  kind: NumKind | null;
  /** Where `raw` starts in the text. */
  index: number;
  /**
   * The two figures of a duration written in two ("7 h 47 min", "7:47 hours",
   * "45:30 minutes"). `value` is the whole of it in minutes.
   */
  parts?: readonly [number, number];
  /** Written "h:mm" without an hour unit, so it may be a time of day. */
  bare?: boolean;
}

/**
 * True for a bare integer a text uses as structure rather than as a reading: a
 * small count or ordinal ("3 signals", "2 days") or one of `windows`, the
 * window lengths the surface names ("the last 7 days").
 */
export function isStructuralInteger(
  token: Pick<ProseMagnitude, "value" | "raw" | "parts">,
  windows: ReadonlySet<number>,
): boolean {
  if (token.parts || /[.,]/.test(token.raw)) return false;
  if (!Number.isInteger(token.value)) return false;
  const abs = Math.abs(token.value);
  return abs <= 3 || windows.has(abs);
}

/** Where the sentence around `index` runs. "18.5" and "ca. 140" do not end one. */
export function sentenceSpanAt(
  text: string,
  index: number,
): { start: number; end: number } {
  let start = 0;
  for (const end of text.matchAll(
    /[.?!]+(?=\s+[^\p{Ll}\d\s]|\s*$)|[。？！]|\n/gu,
  )) {
    const next = end.index + end[0].length;
    if (index < next) return { start, end: next };
    start = next;
  }
  return { start, end: text.length };
}

/** The sentence around `index`. */
export function sentenceAt(text: string, index: number): string {
  const { start, end } = sentenceSpanAt(text, index);
  return text.slice(start, end);
}

/**
 * Month names, for the pass that types a written date as benign.
 *
 * English and German only was not merely a gap — it actively CORRUPTED prose
 * in the other four languages. "Le 21 juillet" left "21" untyped, the plain
 * magnitude pass graded it, no ledger entry matched a day-of-month, and the
 * soft-strip replaced it: the reader got "Le […] juillet". A missing word here
 * costs a mangled sentence, not just a weaker check.
 *
 * The Polish entries are the GENITIVE forms, because that is what a date uses
 * ("21 stycznia"). The nominative "styczeń" would also be unmatchable: the
 * pattern closes with `\b`, and JavaScript's word boundary is defined over
 * ASCII, so a name ending in "ń" followed by a space has no boundary between
 * them.
 */
const MONTHS = [
  // en
  "january|february|march|april|may|june|july|august|september|october|november|december",
  "jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec",
  // de
  "januar|februar|märz|maerz|mai|juni|juli|oktober|dezember",
  // fr
  "janvier|février|fevrier|mars|avril|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre",
  // es
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre",
  // it
  "gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre",
  // pl — genitive, as a date spells it
  "stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|wrzesnia|października|pazdziernika|listopada|grudnia",
  // nl
  "januari|februari|maart|mei|augustus",
  // pt-BR
  "janeiro|fevereiro|março|marco|maio|junho|julho|setembro|outubro|novembro|dezembro",
  // ru — genitive, as a date spells it ("21 июля")
  "января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря",
].join("|");

/**
 * Parse a raw number token honouring the reply language's separators. The
 * other language's separator with one or two digits behind it groups nothing,
 * so it is the decimal point: a model writes "7.1" in German too.
 */
export function parseLocaleNumber(raw: string, locale: Locale): number | null {
  let normalised: string;
  if (/^[+-]?\d+[.,]\d{1,2}$/.test(raw)) {
    normalised = raw.replace(",", ".");
  } else if (locale === "ru") {
    // RU: a space (usually a no-break one) groups thousands, "," is the
    // decimal point.
    normalised = raw.replace(/[\s\u00A0]/g, "").replace(/,/g, ".");
  } else if (DECIMAL_POINT_LOCALES.has(locale)) {
    // "," or a space groups thousands, "." is the decimal point.
    normalised = raw.replace(/[, \u00A0\u202F]/g, "");
  } else {
    // The others: "." or a space groups thousands, "," is the decimal point.
    normalised = raw.replace(/[. \u00A0\u202F]/g, "").replace(/,/g, ".");
  }
  const value = Number.parseFloat(normalised);
  return Number.isFinite(value) ? value : null;
}

/** One reading of a text, with what is already typed taken out of it. */
interface ProseScan {
  prose: string;
  locale: Locale;
  out: ProseMagnitude[];
  /** Take a span; false when part of it is taken already. */
  claim: (start: number, end: number) => boolean;
  runPass: (re: RegExp, handle: (m: RegExpExecArray) => void) => void;
  /** Handler for a pass whose whole match is no reading: take it, grade nothing. */
  benign: (m: RegExpExecArray) => void;
}

function scanOf(prose: string, locale: Locale): ProseScan {
  // Every character index already consumed by a benign / structural token, so
  // a later pass does not re-read its digits as a bare magnitude.
  const consumed = new Array<boolean>(prose.length).fill(false);
  const claim = (start: number, end: number): boolean => {
    for (let i = start; i < end; i += 1) if (consumed[i]) return false;
    for (let i = start; i < end; i += 1) consumed[i] = true;
    return true;
  };
  const runPass = (re: RegExp, handle: (m: RegExpExecArray) => void): void => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(prose)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      handle(m);
    }
  };
  const benign = (m: RegExpExecArray): void => {
    claim(m.index, m.index + m[0].length);
  };
  return { prose, locale, out: [], claim, runPass, benign };
}

const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const MONTH = String.raw`(?:0?[1-9]|1[0-2])`;
const ROW_DAY = String.raw`(?:${DAY}\.${MONTH}\.|${DAY}[/-]${MONTH}|${MONTH}[/-]${DAY})`;
const ROW_DATE = new RegExp(
  String.raw`(?<=(?:^|\n)[ \t]*\|[ \t*]*(?:(?:\p{L}{1,3}\.?,?|\p{L}+,)[ \t]+)?)${ROW_DAY}(?:[ \t]*[-–—][ \t]*${ROW_DAY})?(?=[ \t*]*\|)`,
  "gu",
);

/** Dates in every spelling. Benign. */
function takeDates({ prose, locale, claim, runPass, benign }: ProseScan): void {
  // The English "may" and "march" are verbs unless capitalised or followed by
  // a year: "a pulse of 20 may reflect stress".
  const writtenDate = (m: RegExpExecArray): void => {
    const end = m.index + m[0].length;
    const verb = /(?<![\p{L}])(?:may|march)(?!\p{L})/u.test(m[0]);
    if (verb && !/^,?\s*(?:19|20)\d{2}(?!\d)/.test(prose.slice(end))) return;
    claim(m.index, end);
  };

  // (1) ISO dates — the whole span is benign.
  runPass(/\b\d{4}-\d{2}-\d{2}\b/g, benign);

  // (1a) Spans of days and named weeks, before a pass takes one end of them.
  for (const pattern of dateSpanPatterns(locale, MONTHS, UNIT)) {
    runPass(pattern, writtenDate);
  }

  // (1b) Numeric day-month dates — "3.5.2026", "am 21.12." — where "." is not
  //      the decimal point. A pair without a year reads as a date only after a
  //      word that introduces one: "6.1." closing a sentence is a decimal
  //      written the English way ("Dein HbA1c lag bei 6.1."). Alone in a
  //      table cell nothing but a date ends in that point.
  if (!DECIMAL_POINT_LOCALES.has(locale)) {
    const dayMonth = String.raw`(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.`;
    runPass(
      new RegExp(
        String.raw`(?<![\d.,])${dayMonth}(?:19|20)?\d{2}(?!\d|,\d)|(?<=(?<![\w\u00C0-\u024F])(?:am|vom|zum|bis|seit|ab|dem|den|le|du|au|el|al|il|dal|op|sinds|tot|em|do|od|dnia)\s+)${dayMonth}(?!\d|,\d)|(?<=(?:^|\n|\|)[ \t]*)${dayMonth}(?=[ \t]*\|)`,
        "gi",
      ),
      benign,
    );
  }

  // Turkish without the last point: "21.12 tarihinde".
  runPass(/(?<![\d.,])\d{1,2}\.\d{1,2}(?=\.?\s+tarih)/gu, benign);

  // (1b') The date a table row is named after, also behind a weekday or in
  //       bold: "| 12/20 |", "| Mo, 20.12. |", "| **20-12** |". Only in the
  //       row's first cell: "8/10" further right is a value. No blood
  //       pressure has a part this small.
  runPass(ROW_DATE, benign);
  runPass(/(?<![\d.,/])\d{1,2}\/\d{1,2}\/(?:19|20)\d{2}(?![\d/])/g, benign);

  // (1c) Korean and Chinese dates: "12월 21일", "12月21日", a month alone.
  runPass(
    /(?<![\d.,])(?:0?[1-9]|1[0-2])[월月](?:\s*(?:[12]\d|3[01]|0?[1-9])[일日号])?/gu,
    benign,
  );

  // (1d) Written dates — "July 21st", "21. Juli", "6 May", "Mai 6",
  //     "21 juillet", "21 de julio", "21 lipca". Spanish and Italian put a
  //     particle between the day and the month; without it the day fell
  //     through to the plain-magnitude pass and got stripped out of a
  //     perfectly correct sentence. A day is 1 to 31 and no part of a decimal,
  //     and a number after the month that a unit follows is a value ("In May
  //     12 kg"), as is one after "in" ("In May 28 workouts").
  const day = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
  runPass(
    new RegExp(
      // Cyrillic-safe edges: `\b` is ASCII-only, so «21 июля» has no
      // boundary after the month name.
      String.raw`(?<![\w\u0400-\u04FF]|\d[.,])(?:(?<!(?<!\p{L})(?:in|im|en|em)\s+)(?:${MONTHS})\s+${day}(?:st|nd|rd|th)?(?!\d|[.,:]\d|\s*${UNIT})|${day}\.?\s+(?:de|di|del|dell'|d')?\s*(?:${MONTHS}|${DAY_FIRST_MONTHS}))(?![\w\u0400-\u04FF])`,
      "giu",
    ),
    writtenDate,
  );
}

/** A unit a table states once for a column or row: "Pulse (bpm)", "Weight, kg". */
const LABEL_UNIT = new RegExp(String.raw`[(\[,/]\s*(${UNIT})\s*[)\]]?$`, "iu");

/** The kind of a figure without a unit of its own, from its table's labels. */
function kindFromTable(prose: string, start: number, end: number) {
  for (const label of tableCellAround(prose, start, end)?.labels ?? []) {
    const unit = LABEL_UNIT.exec(label)?.[1];
    if (unit) return unitToKind(unit);
  }
  return null;
}

/** Turkish writes the percent in front of the number: "%93", "yüzde 93". */
function percentInFront(prose: string, start: number): NumKind | null {
  const lead = prose.slice(Math.max(0, start - 8), start);
  if (/(?:(?<!\d\s?)%\s?|(?<!\p{L})yüzde\s+)$/iu.test(lead)) return "percent";
  return null;
}

/** Every "h:mm" in the prose without a minute unit, and its sentence. */
function timeFigures(prose: string): TimeFigure[] {
  const figure = new RegExp(
    String.raw`(?<![\d.,:])(\d{1,3}):([0-5]\d)(?![\d:/]|\s*/|[\s-]*${MINUTES})(?:[\s-]*(${HOURS}|Uhr(?!\p{L})))?`,
    "giu",
  );
  return [...prose.matchAll(figure)].map((m) => {
    const start = m.index;
    const end = start + m[0].length;
    const sentence = sentenceSpanAt(prose, start);
    const cell = tableCellAround(prose, start, end);
    return {
      hours: Number(m[1]),
      minutes: Number(m[2]),
      unit: m[3] ?? "",
      start,
      end,
      before: cell?.before ?? prose.slice(sentence.start, start),
      after: cell?.after ?? prose.slice(end, Math.max(end, sentence.end)),
    };
  });
}

/** Clock times, benign, and the durations that share their shape. */
function takeTimes({ prose, out, claim, runPass, benign }: ProseScan): void {
  // (2) Clock times only a clock time is written like: "7.45 Uhr",
  //     "7시 45분", "7点45分".
  runPass(
    new RegExp(
      String.raw`(?<![\d.,:])\d{1,2}[.:]\d{2}(?=\s*Uhr(?!\p{L}))|(?<![\d.,])(?:[01]?\d|2[0-4])(?:시(?!간)(?:\s*[0-5]?\d분)?|点(?:[0-5]?\d分)?)`,
      "giu",
    ),
    benign,
  );

  // (2a) Durations in two figures: "7 h 47 min", "7 hours and 47 minutes",
  //      "7시간 47분", the French "7 h 47", and "7:47 hours", "45:30 minutes".
  //      One magnitude in minutes. A running pace ("5:12 min/km") is none.
  const pushDuration = (
    index: number,
    raw: string,
    first: number,
    second: number,
    minutes = first * 60 + second,
    bare = false,
  ): void => {
    if (!claim(index, index + raw.length)) return;
    out.push({
      value: minutes,
      raw,
      kind: "duration",
      index,
      parts: [first, second],
      bare,
    });
  };
  runPass(
    new RegExp(
      String.raw`(?<!\d|\d[.,])(\d{1,3})(?:[\s-]*(?:${alternation(HOUR_WORDS)})\.?[\s,]*(?:(?:and|und|et|y|e|i|en|и|ve)\s+)?([0-5]?\d)[\s-]*(?:${MINUTES}|分)|\s*h\s*([0-5]\d)(?![\d%]|[.,:]\d|\s*${UNIT}))`,
      "giu",
    ),
    (m) => pushDuration(m.index, m[0], Number(m[1]), Number(m[2] ?? m[3])),
  );
  runPass(
    new RegExp(
      String.raw`(?<![\d.,:])(\d{1,3}):([0-5]\d)(?=[\s-]*${MINUTES}(?!\s*/))`,
      "giu",
    ),
    (m) => {
      const [first, second] = [Number(m[1]), Number(m[2])];
      pushDuration(m.index, m[0], first, second, first + second / 60);
    },
  );
  const figures = timeFigures(prose);
  figures.forEach(({ hours, minutes, start, unit }, i) => {
    if (!isLength(prose, figures, i)) return;
    const raw = /^\d+:\d+/.exec(prose.slice(start))![0];
    pushDuration(start, raw, hours, minutes, undefined, !unit);
  });

  // (2b) Every other one is a clock time: "22:45", "9:15 uur", "7:30:00".
  runPass(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, benign);
}

/**
 * Tokenize the prose into gradeable magnitudes. Everything that is positively
 * typed as benign — an ISO or written date, a clock time, a bare year, an
 * English ordinal, or a numbered-list marker — is skipped, so it is never
 * graded and never stripped. Range pairs decompose into two endpoint
 * magnitudes.
 */
export function tokenizeMagnitudes(
  prose: string,
  locale: Locale,
): ProseMagnitude[] {
  const scan = scanOf(prose, locale);
  const { out, claim, runPass, benign } = scan;
  takeDates(scan);
  takeTimes(scan);

  // A space (plain, no-break or narrow no-break) groups thousands in every
  // language: "8 000 steps" is how the guideline section itself writes it.
  // Not when a letter is glued on ("3 100er days") or a unit follows whose
  // values stay small ("4 120 mmHg readings"): then the space separates a
  // count from a value.
  const spaced = String.raw`[+-]?\d{1,3}(?:[ \u00A0\u202F]\d{3})+(?!\d|[^\W\d_]|\s*(?:${SMALL_VALUE_UNIT_ALTERNATION})(?![a-z]))`;
  const decimalPoint = DECIMAL_POINT_LOCALES.has(locale);
  // Each reading also takes the other language's decimal point, one or two
  // digits long, as part of the number. Split at it, "3.2" is a 3 and a 2,
  // which both count as structure, and an invented figure passes.
  const numFrag = decimalPoint
    ? String.raw`[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?|${spaced}(?:\.\d+)?|[+-]?\d+(?:\.\d+|,\d{1,2}(?!\d))?`
    : locale === "ru"
      ? // ru groups thousands with a space (usually a no-break one) and
        // writes the decimal point as a comma: "1 200,5".
        String.raw`[+-]?\d{1,3}(?:[\s\u00A0]\d{3})+(?:,\d+)?|[+-]?\d+(?:,\d+|\.\d{1,2}(?!\d))?`
      : String.raw`[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?|${spaced}(?:,\d+)?|[+-]?\d+(?:,\d+|\.\d{1,2}(?!\d))?`;

  // (4) English ordinals — "21st", "3rd" (a day-of-month or a rank).
  runPass(/\b\d{1,3}(?:st|nd|rd|th)\b/gi, benign);

  // (5) Numbered-list markers at line start — "1. Cut back on sodium".
  runPass(/(?:^|\n)[ \t]*\d{1,3}\.[ \t]/g, benign);

  // (5b) Hyphenated time-span adjectives — "10-year", "7-day", "12-week". The
  //      number is a window length, never a health magnitude. Hours / minutes
  //      are deliberately excluded so a real duration ("7.4 hours") is graded.
  runPass(/\b\d{1,3}-(?:year|yr|month|week|day)s?\b/gi, benign);

  // (6) Bare years.
  runPass(BARE_YEAR, benign);

  // (7) Range pairs — "60-100", "between 120 and 135", "from 120 to 135". Both
  //     endpoints are decomposed into magnitudes graded independently. The unit
  //     that trails the pair kinds both endpoints.
  const rangeUnit = String.raw`(?:\s*(${UNIT}))?`;
  const dashRange = new RegExp(
    String.raw`\b(\d+(?:[.,]\d+)?)\s*(?:-|–|—|to|bis|ile|ila)\s*(\d+(?:[.,]\d+)?)${rangeUnit}`,
    "giu",
  );
  const pushRange = (m: RegExpExecArray): void => {
    if (!claim(m.index, m.index + m[0].length)) return;
    const kind = m[3] ? unitToKind(m[3]) : percentInFront(prose, m.index);
    let from = 0;
    for (const raw of [m[1], m[2]]) {
      const at = m[0].indexOf(raw, from);
      from = at + raw.length;
      const value = parseLocaleNumber(raw, locale);
      if (value === null) continue;
      const index = m.index + at;
      out.push({
        value: Math.abs(value),
        raw,
        kind: kind ?? kindFromTable(prose, index, index + raw.length),
        index,
      });
    }
  };
  runPass(dashRange, pushRange);
  const wordRange = new RegExp(
    String.raw`\b(?:between|from|zwischen|von)\s+(\d+(?:[.,]\d+)?)\s+(?:and|to|und|bis)\s+(\d+(?:[.,]\d+)?)${rangeUnit}`,
    "giu",
  );
  runPass(wordRange, pushRange);

  // (8) Percents — "93%", "93 percent", "93 por ciento".
  runPass(
    new RegExp(String.raw`(${numFrag})\s*(${PERCENT_ALTERNATION})`, "gi"),
    (m) => {
      if (!claim(m.index, m.index + m[0].length)) return;
      const value = parseLocaleNumber(m[1], locale);
      if (value !== null)
        out.push({ value, raw: m[1], kind: "percent", index: m.index });
    },
  );

  // (9) Unit-suffixed measurements — "72.4 kg", "128 mmHg", "10,000 steps",
  //     "7,4 Stunden", "10 000 pas".
  runPass(new RegExp(String.raw`(${numFrag})\s*(${UNIT})`, "giu"), (m) => {
    if (!claim(m.index, m.index + m[0].length)) return;
    const value = parseLocaleNumber(m[1], locale);
    if (value !== null)
      out.push({ value, raw: m[1], kind: unitToKind(m[2]), index: m.index });
  });

  // (10) Everything left — plain magnitudes (no benign type, no unit). "i"
  //      for the unit lookahead inside `numFrag`.
  runPass(new RegExp(`(?:${numFrag})`, "gi"), (m) => {
    if (!claim(m.index, m.index + m[0].length)) return;
    const value = parseLocaleNumber(m[0], locale);
    if (value !== null)
      out.push({
        value,
        raw: m[0],
        kind:
          percentInFront(prose, m.index) ??
          kindFromTable(prose, m.index, m.index + m[0].length),
        index: m.index,
      });
  });

  return out;
}

/**
 * The numbers in `text` that `admitted` refuses, read the way the reader's
 * language writes them. A model that answers a non-English reader in English
 * writes English separators ("8,512 steps"), so the English reading runs too,
 * and the reading with fewer refusals is taken as the one the text was
 * written in.
 *
 * Trade-off: for a non-English reader the check is the looser of the two
 * readings. An invented figure that happens to pass under the other reading
 * ("12.345" read as twelve point three, matching a real 12.3) passes. The
 * alternative refused every honest English-separated figure a model writes
 * for a German reader, which is the more common shape by far.
 */
export function refusedProseNumbers(
  text: string,
  locale: Locale,
  admitted: (token: ProseMagnitude) => boolean,
): ProseMagnitude[] {
  const refused = (reading: Locale) =>
    tokenizeMagnitudes(text, reading).filter((token) => !admitted(token));
  const own = refused(locale);
  if (own.length === 0 || locale === "en") return own;
  const english = refused("en");
  return english.length < own.length ? english : own;
}
