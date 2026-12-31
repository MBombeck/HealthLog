/**
 * Phone numbers inside a free text line: the call links on the emergency
 * card, on the page behind its QR code and in the offline copy, and the call
 * button on the Wallet pass, all from this one reading.
 *
 * A number starts with `+` or `0`, or stands in the North American grouping
 * with brackets, hyphens or dots, or is the last part after a comma. Dates and times are taken out first: a
 * birth date beside a name must never become something to dial.
 */

export interface PhoneInText {
  /** Where the number stands in the line, `[start, end)`. */
  start: number;
  end: number;
  /** As written. */
  text: string;
  /** For a `tel:` address: digits, with a leading `+` when there was one. */
  dial: string;
}

/** Between two digits of one number: spaces, hyphens, slashes, dots, brackets. */
const SEP = "[ \\t\\u00a0\\u202f\\-\\u2010\\u2011\\u2013/().]";

const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const MONTH = "(?:0?[1-9]|1[0-2])";
const YEAR = "(?:19|20)\\d{2}";
const CLOCK = "(?:[01]?\\d|2[0-4])";
/** Not inside a longer run of digits, so "+49-30-12-1980" stays a number. */
const BEFORE = "(?<![\\d+])(?<!\\d[./-])";
const AFTER = "(?![./-]?\\d)";
/** Groups set apart by spaces inside "+49 30 12 1980 34" are no date. */
const NOT_ABROAD = "(?<!\\+[\\d ()./-]{1,20})";

const NOT_A_NUMBER = [
  // 01.02.1980, 1/2/1980, 1. 2. 1980, 01 02 1980, 01021980, 01.02.80
  `${BEFORE}${DAY}[./-] ?${MONTH}[./-] ?${YEAR}(?!\\d)`,
  `${NOT_ABROAD}${BEFORE}${DAY} ${MONTH} ${YEAR}(?!\\d)`,
  `${BEFORE}(?:0[1-9]|[12]\\d|3[01])(?:0[1-9]|1[0-2])${YEAR}${AFTER}`,
  `${BEFORE}${DAY}[./-]${MONTH}[./-]\\d{2}${AFTER}`,
  // 1980-02-01, 1980 02 01, 19800201
  `${BEFORE}${YEAR}[./-]${MONTH}[./-]${DAY}(?!\\d)`,
  `${NOT_ABROAD}${BEFORE}${YEAR} ${MONTH} ${DAY}(?!\\d)`,
  `${BEFORE}${YEAR}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])${AFTER}`,
  // 08:30, 08.00-12.00, 0800-1200, 8-12 Uhr
  `${BEFORE}${CLOCK}:[0-5]\\d(?::[0-5]\\d)?(?!\\d)`,
  `${BEFORE}${CLOCK}\\.[0-5]\\d ?[\\-\\u2013] ?${CLOCK}\\.[0-5]\\d${AFTER}`,
  `${BEFORE}(?:[01]\\d|2[0-4])[0-5]\\d ?[\\-\\u2013] ?(?:[01]\\d|2[0-4])[0-5]\\d${AFTER}`,
  `(?<=[ (])${CLOCK} ?[\\-\\u2013] ?${CLOCK}(?= ?(?:uhr|h|am|pm)(?!\\p{L}))`,
].map((source) => new RegExp(source, "giu"));

const HIDDEN = "\u0000";

/** The line with every date and time blanked out, at the same length. */
function withoutDates(line: string): string {
  return NOT_A_NUMBER.reduce(
    (text, pattern) => text.replace(pattern, (m) => HIDDEN.repeat(m.length)),
    line,
  );
}

const CANDIDATE = new RegExp(
  `(?<![\\p{L}\\d])(?:\\+|\\(?0)(?:${SEP}*\\d)+`,
  "gu",
);
const NORTH_AMERICAN =
  /(?<![\p{L}\d+])(?:1[ .-])?(?:\(\d{3}\) ?\d{3}[ .-]\d{4}|\d{3}([.-])\d{3}\1\d{4})(?![.-]?\d)/gu;
/**
 * What the form writes after the name, "Sam Doe, 612 345 678": a number of a
 * country whose numbers begin with neither. Only as the line's last part.
 */
const LAST_PART = /(?<=\p{L}\)?, )\d[\d ()/.-]*\d$/gu;

/** Where a second number may begin inside one run: "030 1234567 / 0170 …". */
const NEXT_NUMBER = /[ \t\u00a0\u202f/]+(?=\+|\(?0\d{2})/;

function dialOf(text: string): string | null {
  // "+49 (0)170": the bracketed zero is only dialled without the prefix.
  const plain = text.startsWith("+") ? text.replace(/\(0\)/, "") : text;
  const dial = plain.replace(/[^\d+]/g, "");
  return /^(?:\+[1-9]\d{5,14}|0(?!00)\d{6,14})$/.test(dial) ? dial : null;
}

/** One run as one number, or as the several it holds when it is too long. */
function readRun(text: string, start: number): PhoneInText[] {
  // Cut free of the number before it, a date shows itself as one.
  if (withoutDates(text).startsWith(HIDDEN)) return [];
  const digits = text.replace(/\D/g, "").length;
  const dial = digits <= 13 ? dialOf(text) : null;
  if (dial) return [{ start, end: start + text.length, text, dial }];
  const gap = NEXT_NUMBER.exec(text);
  if (gap) {
    const next = gap.index + gap[0].length;
    return [
      ...readRun(text.slice(0, gap.index), start),
      ...readRun(text.slice(next), start + next),
    ];
  }
  const long = dialOf(text);
  return long ? [{ start, end: start + text.length, text, dial: long }] : [];
}

/** Every phone number in one line, in order. */
export function phoneNumbersIn(line: string): PhoneInText[] {
  const masked = withoutDates(line);
  const found = [...masked.matchAll(CANDIDATE)].flatMap((m) =>
    readRun(m[0], m.index),
  );
  for (const pattern of [NORTH_AMERICAN, LAST_PART]) {
    for (const m of masked.matchAll(pattern)) {
      const start = m.index;
      const end = start + m[0].length;
      const dial = m[0].replace(/\D/g, "");
      if (dial.length < 7 || dial.length > 15) continue;
      found.push({ start, end, text: m[0], dial });
    }
  }
  // Two readings of one place: the one that begins first is the whole number.
  return found
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .reduce<PhoneInText[]>((kept, next) => {
      const last = kept.at(-1);
      return last && next.start < last.end ? kept : [...kept, next];
    }, []);
}

/** The first phone number in the contacts, for the call button. */
export function firstPhoneNumber(contacts: string | null): string | null {
  // One line at a time: a number never runs on into the next line.
  for (const line of contacts?.split("\n") ?? []) {
    const [first] = phoneNumbersIn(line);
    if (first) return first.dial;
  }
  return null;
}

/** A line cut at its numbers, for a rendering that links each one. */
export function phoneSegments(
  line: string,
): Array<{ text: string; dial?: string }> {
  const segments: Array<{ text: string; dial?: string }> = [];
  let at = 0;
  for (const { start, end, text, dial } of phoneNumbersIn(line)) {
    if (start > at) segments.push({ text: line.slice(at, start) });
    segments.push({ text, dial });
    at = end;
  }
  if (at < line.length) segments.push({ text: line.slice(at) });
  return segments;
}
