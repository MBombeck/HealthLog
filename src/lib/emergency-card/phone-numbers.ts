/**
 * Phone numbers inside a free text line: the call links on the emergency
 * card, on the page behind its QR code and in the offline copy, and the call
 * button on the Wallet pass, all from this one reading.
 *
 * What is dialled is every digit of the number as written, or nothing: a
 * shortened number calls a stranger. So a run of digits is read as a whole
 * first; it is cut only where something else plainly begins (a second number,
 * a date, "(24h)", "18 Uhr"), and where that is not plain it is no link.
 *
 * A number starts with `+` or `0`, has nine digits or more at the end of its
 * line, or is the last part after a comma. A birth date beside a name must
 * never become something to dial.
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
const SPACE = "[ \\t\\u00a0\\u202f]";
const SEP = "[ \\t\\u00a0\\u202f\\-\\u2010\\u2011\\u2013/().]";
const RUN = new RegExp(`(?<![\\p{L}\\d])[+(]?\\d(?:${SEP}*\\+?\\d)*`, "gu");

const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const MONTH = "(?:0?[1-9]|1[0-2])";
const YEAR = "(?:19|20)\\d{2}";
const CLOCK = "(?:[01]?\\d|2[0-4])";
/** Not inside a longer run of digits, so "+49-30-12-1980" stays a number. */
const BEFORE = "(?<![\\d+])(?<!\\d[./-])";
const AFTER = "(?![./-]?\\d)";

/** Dates and times by their own shape, wherever they stand. */
const PLAIN_DATES = [
  // 01.02.1980, 1/2/1980, 1. 2. 1980
  `${BEFORE}${DAY}[./-] ?${MONTH}[./-] ?${YEAR}(?!\\d)`,
  // 1980-02-01
  `${BEFORE}${YEAR}[./-]${MONTH}[./-]${DAY}(?!\\d)`,
  // 08:30, 08.00-12.00, 8-12 Uhr
  `${BEFORE}${CLOCK}:[0-5]\\d(?::[0-5]\\d)?(?!\\d)`,
  `${BEFORE}${CLOCK}\\.[0-5]\\d ?[\\-\\u2013] ?${CLOCK}\\.[0-5]\\d${AFTER}`,
  `(?<=[ (])${CLOCK} ?[\\-\\u2013] ?${CLOCK}(?= ?(?:uhr|h|am|pm)(?!\\p{L}))`,
].map((source) => new RegExp(source, "giu"));

/** Digits that are a date or a time on their own, and may be part of a number. */
const EIGHT_DIGITS = [
  // 01021980, 19800201, 0800-1200
  `${BEFORE}(?:0[1-9]|[12]\\d|3[01])(?:0[1-9]|1[0-2])${YEAR}${AFTER}`,
  `${BEFORE}${YEAR}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])${AFTER}`,
  `${BEFORE}(?:[01]\\d|2[0-4])[0-5]\\d ?[\\-\\u2013] ?(?:[01]\\d|2[0-4])[0-5]\\d${AFTER}`,
];
const LOOSE_DATES = [
  // 01 02 1980, 1980 02 01, 01.02.80
  `${BEFORE}${DAY} ${MONTH} ${YEAR}(?!\\d)`,
  `${BEFORE}${YEAR} ${MONTH} ${DAY}(?!\\d)`,
  `${BEFORE}${DAY}[./-]${MONTH}[./-]\\d{2}${AFTER}`,
];
const MAYBE_EIGHT = new RegExp(EIGHT_DIGITS.join("|"), "u");
const MAYBE_DATE = new RegExp(LOOSE_DATES.join("|"), "u");

/** The place in a list: "1. 0170 …", "2) 0201 …", not "1.212.555.3004". */
const LIST_NUMBER =
  /^\s*(?:[1-9]\d?[.)](?:[ \t\u00a0\u202f]+(?=[+(]?\d)|(?=\+|\(?0))|\([1-9]\d?\)[ \t\u00a0\u202f]*(?=\+|\(?0))/;

const HIDDEN = "\u0000";

const digitsIn = (text: string) => text.replace(/\D/g, "").length;

/** The longest number the plan allows; more digits are more than one number. */
const MAX_DIGITS = 15;
/** A run with more is no row of numbers anybody dials: no link. */
const MAX_RUN_DIGITS = 60;
/** Fewer than this beside something cut away is a piece, not a number. */
const MIN_BESIDE_A_CUT = 8;

const NORTH_AMERICAN =
  /^(?:1[ .-])?(?:\(\d{3}\) ?\d{3}[ .-]\d{4}|\d{3}([.-])\d{3}\1\d{4})$/;

/** A run, or a piece of one, on its way to a number. */
interface Piece {
  text: string;
  start: number;
  /** Something beside it was taken away, so a short rest is not a number. */
  cut: boolean;
}

const trimmed = ({ text, start, cut }: Piece): Piece => {
  const lead = /^[^\d+(]*/.exec(text)![0].length;
  return {
    text: text.slice(lead).replace(/[^\d]+$/, ""),
    start: start + lead,
    cut,
  };
};

const sliced = (piece: Piece, from: number, to: number, cut = true): Piece =>
  trimmed({
    text: piece.text.slice(from, to),
    start: piece.start + from,
    cut: cut || piece.cut,
  });

/** Every `+` begins a number, and so does a bracket after a whole one. */
function atPlusAndBracket(piece: Piece): Piece[] {
  const plus = piece.text.indexOf("+", 1);
  if (plus > 0) {
    return [
      ...atPlusAndBracket(sliced(piece, 0, plus)),
      ...atPlusAndBracket(sliced(piece, plus, piece.text.length)),
    ];
  }
  for (const { index } of piece.text.matchAll(/\(/g)) {
    // "0170 1234567 (24h)", "0170 1234567 (2)", not "+49 (0)170 …".
    if (digitsIn(piece.text.slice(0, index)) >= 7) {
      return [
        sliced(piece, 0, index),
        ...atPlusAndBracket(sliced(piece, index + 1, piece.text.length)),
      ];
    }
  }
  return [piece];
}

/**
 * "1980 0170 1234567", "2 - 0170 1234567": a whole number after digits that
 * are none of it. Before a number without a zero they cannot be told from a
 * prefix, so "2 212-555-3004" is no number.
 */
function afterStrayDigits(piece: Piece): Piece[] {
  const { text } = piece;
  const stray =
    /^\(?[1-9]\d{0,5}\)?[ \t\u00a0\u202f]+(?:[-\u2013/][ \t\u00a0\u202f]*)?(?=\(?0\d{2})|^[1-9]\d?[-\u2013/.](?=\(?0\d{2})/.exec(
      text,
    );
  const rest = stray && sliced(piece, stray[0].length, text.length);
  if (rest && digitsIn(rest.text) >= 9) return [rest];
  // "347 012 3456" is an area code and its number; "2 0201 1230" is unclear.
  if (rest && !(/^\(?\d{3}(?!\d)/.test(text) && digitsIn(rest.text) === 7)) {
    return [];
  }
  const front = /^(\d{1,2})[ \t\u00a0\u202f][ \t\u00a0\u202f\-\u2013/]*/.exec(
    text,
  );
  return front &&
    !/^[178]$/.test(front[1]) &&
    NORTH_AMERICAN.test(text.slice(front[0].length))
    ? []
    : [piece];
}

/** Takes a date or a time out of a run, unless it is part of the number. */
function besideDates(piece: Piece): Piece[] {
  const eight = MAYBE_EIGHT.exec(piece.text);
  // Groups set apart by spaces inside "+49 30 12 1980 34" are no date.
  const loose = piece.text.startsWith("+") ? null : MAYBE_DATE.exec(piece.text);
  const date = eight ?? loose;
  if (!date) return [piece];
  const before = digitsIn(piece.text.slice(0, date.index));
  const rest = () => [
    sliced(piece, 0, date.index),
    ...besideDates(
      sliced(piece, date.index + date[0].length, piece.text.length),
    ),
  ];
  if (before === 0) return rest().slice(1);
  if (eight && digitsIn(piece.text) <= MAX_DIGITS) {
    // "+852 2123-1200", "040 19801212": only an area code stands before it.
    // Seven digits before it may be a number of their own: not to be told.
    return before < 7 ? [piece] : [];
  }
  // "0151 53 97 25 06 1980": the pairs of the number, or a date after it. Only
  // after a number written in one block is it plainly a date.
  return /\d{7}[^\d]*$/.test(piece.text.slice(0, date.index)) ? rest() : [];
}

/** After a number, these say that the digits before them are none of it. */
const UNIT =
  /^(?:uhr|h|hrs?|hours|std|am|pm|min|mins|minutes|minuten|minuti|minutos|minut|мин|km|км|jahre?|years?|ans|años|anni|jaar|lat|anos|лет|года?)$/iu;
/** A short group behind a slash or a dash that stands apart. */
const UNCLEAR_END =
  /(?:\/[ \t\u00a0\u202f]*|[ \t\u00a0\u202f][-\u2010\u2011\u2013][ \t\u00a0\u202f]*)\d{1,3}$/;

/** "9 bis 17": a word between two hours. */
const UNTIL = /^ ?(?:bis|to|till|until|à|a|tot|do|до) ?\d{1,2}(?!\d)/iu;

/**
 * Whether these digits already are a whole number, however it is grouped: as
 * long as numbers of its kind get. "+49 2361 5312" is not, so "1980" may
 * still be its last group.
 */
function isWhole(text: string): boolean {
  const longest = text.startsWith("+")
    ? 11
    : text.startsWith("00")
      ? 13
      : /^\(?0/.test(text)
        ? 10
        : 9;
  return digitsIn(text) >= longest;
}

/** The last number of "… / 0201 12 34 56", without the "(0)" nobody dials. */
const lastNumber = (text: string) =>
  text
    .replace(/^.*\d.*\/[ \t\u00a0\u202f]*(?=\(?0\d{2})/, (head) =>
      digitsIn(head) >= 7 ? "" : head,
    )
    .replace(/^(\+.*?)\(0\)/, "$1");

/** Every number of these countries has eleven digits. */
const ELEVEN_DIGITS = /^\+(?:1|33|34|41|48)(?!\d)/;

/**
 * Whether the last group goes on with the ones before it: pairs or triples
 * of one length, and it as long or the shorter rest, "0151 12 34 56 78" and
 * "0170 12 34 56 7". Longer than numbers get, it is something else.
 */
function goesOn(text: string): boolean {
  const groups = text.match(/\d+/g)!.map((digits) => digits.length);
  const last = groups.pop()!;
  const size = groups.at(-1)!;
  if (size > 3 || last > size) return false;
  let equal = 0;
  // The first group is the prefix, "030 123 456 7".
  while (groups.length > 1 && groups.at(-1) === size) {
    groups.pop();
    equal += 1;
  }
  // "02361 9 12 34 56": the odd digit may stand in front.
  if (groups.length > 1 && groups.at(-1)! < size) groups.pop();
  const abroad = /^(?:\+|00)/.test(text);
  if (equal < 2 || groups.length > (abroad ? 2 : 1)) return false;
  // "06 12 34 56 78" is whole.
  if (!abroad && (groups[0] ?? 0) < 3) return false;
  const longest = ELEVEN_DIGITS.test(text)
    ? 11
    : text.startsWith("00")
      ? 15
      : abroad
        ? 13
        : 12;
  return digitsIn(text) <= longest;
}

function yearAfterWhole(text: string): RegExpExecArray | null {
  const year = /[ \t\u00a0\u202f](?:19|20)\d{2}$/.exec(text);
  return year && isWhole(text.slice(0, year.index)) ? year : null;
}

/**
 * Leaves out a last short group that belongs to the words after it: "24/7",
 * "18 Uhr", "2. Stock", "9 bis 17". Where it may as well be the end of the
 * number, there is no number.
 */
function withoutNote(piece: Piece, after: string): Piece | null {
  // "24/7", or a year of birth after a whole number.
  const always =
    /[ (]24\/7$|(?<=\d{7}) (?:19|20)\d{2}$/.exec(piece.text) ??
    yearAfterWhole(piece.text);
  if (always) return sliced(piece, 0, always.index);
  // "/ 8", "/68", " - 2": another ending, a floor, an extension.
  const end = UNCLEAR_END.exec(piece.text);
  const unclear = end && digitsIn(piece.text.slice(0, end.index)) >= 7;
  const group = new RegExp(
    `^(.*?(\\d+))${SEP}*${SPACE}${SEP}*(\\d{1,4})$`,
    "u",
  ).exec(piece.text);
  if (!group) {
    // "0201 1234567 9-17": hours, or the end of the number.
    const hours = new RegExp(
      `\\d{5}${SPACE}+${CLOCK} ?[\\-\\u2013] ?${CLOCK}$`,
      "u",
    ).test(piece.text);
    return hours || unclear ? null : piece;
  }
  const [, before, block, note] = group;
  const cut = sliced(piece, 0, before.length);
  const ordinal = /^\. ?\p{L}/u.test(after);
  const word = /^ ?(\p{L}+)/u.exec(after)?.[1];
  const more = !end && goesOn(lastNumber(piece.text));
  if (
    (word && (UNIT.test(word) || (note.length <= 2 && UNTIL.test(after)))) ||
    (ordinal && note.length === 1)
  ) {
    return more ? null : cut;
  }
  // A lone digit before a word may count it: "7 days".
  if (more && !unclear && !(word && note.length === 1)) return piece;
  // One more group after a whole number, with nothing that says what it is.
  if (
    unclear ||
    (!after.trim() && (note.length === 1 || isWhole(lastNumber(before))))
  ) {
    return null;
  }
  if (!ordinal && !word) return piece;
  // A lone digit, or two after a longer group, may count something ("80
  // guests"): not to be told. Groups of one length go on: "... 67 89 Sam".
  const odd =
    note.length === 1 ||
    block.length >= 5 ||
    isWhole(lastNumber(before)) ||
    (note.length === 2 && block.length === 4);
  return odd ? null : piece;
}

function dialOf(text: string, nonzero: boolean): string | null {
  // "+49 (0)170": the bracketed zero is only dialled without the prefix.
  const plain = text.startsWith("+") ? text.replace(/\(0\)/, "") : text;
  const dial = plain.replace(/[^\d+]/g, "");
  if (nonzero && /^[1-9]\d{6,14}$/.test(dial)) return dial;
  return /^(?:\+[1-9]\d{5,14}|0(?!00)\d{6,14})$/.test(dial) ? dial : null;
}

/** Every way to read a run as several whole numbers, cut before a zero. */
function splits(piece: Piece, nonzero: boolean): Piece[][] {
  const ways: Piece[][] = [];
  for (const gap of piece.text.matchAll(/[ \t\u00a0\u202f/]+(?=\(?0\d{2})/g)) {
    const first = sliced(piece, 0, gap.index, false);
    if (digitsIn(first.text) < 7 || !dialOf(first.text, nonzero)) continue;
    const next = gap.index + gap[0].length;
    const rest = sliced(piece, next, piece.text.length, false);
    if (digitsIn(rest.text) >= 7 && dialOf(rest.text, false)) {
      ways.push([first, rest]);
    }
    ways.push(...splits(rest, false).map((way) => [first, ...way]));
  }
  return ways;
}

/** One piece as one number, as the several it holds, or as nothing. */
function readPiece(piece: Piece, nonzero: boolean): PhoneInText[] {
  // `splits` tries every cut: a long run would hold the server for seconds.
  if (digitsIn(piece.text) > MAX_RUN_DIGITS) return [];
  const read = (p: Piece, own: boolean): PhoneInText[] => {
    const dial = dialOf(p.text, own);
    if (!dial || (p.cut && digitsIn(dial) < MIN_BESIDE_A_CUT)) return [];
    return [
      { start: p.start, end: p.start + p.text.length, text: p.text, dial },
    ];
  };
  const ways = splits(piece, nonzero);
  // " / " between two whole numbers parts them; a mere space may stand inside
  // one, so it does only where the run is too long for one and there is no
  // second way to cut it.
  const slashed = ways.filter((way) =>
    way
      .slice(1)
      .every((p) => /\/\s*$/.test(piece.text.slice(0, p.start - piece.start))),
  );
  const [way] = slashed.length === 1 ? slashed : ways.length === 1 ? ways : [];
  const fits = digitsIn(piece.text) <= MAX_DIGITS;
  if (ways.length === 0) return read(piece, nonzero);
  if (!way || (fits && slashed.length !== 1)) return [];
  return way.flatMap((p, i) => read(p, i === 0 && nonzero));
}

/** Whether a run that starts with neither `+` nor `0` is a number here. */
function isBareNumber(piece: Piece, line: string): boolean {
  const { text, start } = piece;
  if (/^(?:\+|\(?0)/.test(text)) return false;
  if (NORTH_AMERICAN.test(text)) return true;
  const before = line.slice(0, start);
  const after = line.slice(start + text.length);
  const last = /^\s*(?:[,;(]|$)/.test(after) || piece.cut;
  // What the form writes: "Sam Doe, 612 345 678".
  if (/\p{L}\)?, $/u.test(before) && after === "") return digitsIn(text) >= 7;
  // "Oma (80) 612 …" keeps its age apart; "(11) 91234-5678" is an area code.
  if (text.startsWith("(") && !/^\(\d{2}\) ?9?\d{4}-\d{4}$/.test(text)) {
    return false;
  }
  return (
    last &&
    digitsIn(text) >= 9 &&
    /(?:^\s*|[\p{L}:;)]\s*|[\p{L})],\s*)$/u.test(before)
  );
}

/** Every phone number in one line, in order. */
export function phoneNumbersIn(line: string): PhoneInText[] {
  const masked = PLAIN_DATES.reduce(
    (text, pattern) => text.replace(pattern, (m) => HIDDEN.repeat(m.length)),
    line,
  ).replace(LIST_NUMBER, (m) => " ".repeat(m.length));
  return [...masked.matchAll(RUN)].flatMap((m) => {
    const end = m.index + m[0].length;
    const cut =
      /\u0000[^\p{L}\d]*$/u.test(masked.slice(0, m.index)) ||
      /^[^\p{L}\d]*\u0000/u.test(masked.slice(end));
    return atPlusAndBracket({ text: m[0], start: m.index, cut })
      .flatMap(afterStrayDigits)
      .flatMap(besideDates)
      .flatMap((piece) => {
        const read = withoutNote(
          piece,
          masked.slice(piece.start + piece.text.length),
        );
        return read ? readPiece(read, isBareNumber(read, masked)) : [];
      });
  });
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
