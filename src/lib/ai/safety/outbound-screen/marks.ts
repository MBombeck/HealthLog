/**
 * What every dose pattern would otherwise repeat is found once per sentence
 * and replaced by a mark: the person's own medicines, the units of an amount
 * and, per language, the words for a medicine. The patterns ask for the mark.
 *
 * V8 turns each pattern into machine code and has a fixed room for all of it;
 * when that is full the process ends. With the words written out in every
 * pattern one person's set took 40 MB, and each further person brought another,
 * because their medicines were written in as well.
 */
import {
  COUNT_WORDS,
  LETTER,
  MASS_WORDS,
  UNIT_END,
  type LocaleBank,
  type Rule,
  type Vocabulary,
} from "./shared";

const NAME = "zqn";
const NOUN = "zqm";
const DRUG = "zqk";
/** As long as what it stands for, so a distance in a pattern stays the same. */
const mark = (kind: string, found: string) => kind.padEnd(found.length, "x");

/** A reply that happens to hold a mark must not read as a match. */
export const withoutMarks = (text: string): string =>
  text.replace(/[\u0296-\u0298]/g, "?").replace(/z(?=q[nmk])/gi, "z-");

/**
 * Bold, italics, code and quotation marks around words. A model writes
 * "you can stop **Eliquis**", and the patterns ask for the word itself. Only
 * the screen reads the text this way; the reader sees it as it was written.
 */
export const withoutEmphasis = (text: string): string =>
  text
    // A label of several words keeps its opening mark where it starts a
    // sentence: "“End medication” closes the entry" is about a button, which
    // `stop-forms.ts` lets through.
    .replace(
      /\*\*|__|`+|(?<=^|[.?!]\s)(["“„«‹]\s?)(?=[^"“”„«»‹›.?!\n]*[^"“”„«»‹›.?!\s]\s+[^"“”„«»‹›.?!\s][^"“”„«»‹›.?!\n]*["“”»›]\s\p{L})|["“”„‟「」『』]|[«‹]\s?|\s?[»›]/gmu,
      (_, label?: string) => label ?? "",
    )
    .replace(/\*(?=\S)([^*\n]+)(?<=\S)\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}])_(?=\S)([^_\n]+)(?<=\S)_(?![a-z\d])/giu, "$1")
    // An apostrophe is no quotation mark: only a pair around whole words.
    .replace(
      /(?<=^|[\s('’])['‘‚’]([^'‘’\n]+)['‘’](?=[\s.,;:!?)]|$|[\u3131-\uD7A3\u4E00-\u9FFF])/g,
      "$1",
    );

export const markNames = (text: string, names: RegExp): string =>
  text.replace(names, (found) => {
    // The ending a name may carry can reach over a question mark or a quote.
    const [after] = /(?:[^\p{L}\p{N}\s-][^\s]{0,3})?$/u.exec(found) ?? [""];
    return mark(NAME, found.slice(0, found.length - after.length)) + after;
  });

const UNITS = new RegExp(
  `(?<![${LETTER}а-яё])(?:(${COUNT_WORDS})|(${MASS_WORDS})|(?:ml|мл))${UNIT_END}`,
  "gi",
);
const markUnits = (text: string): string =>
  text.replace(UNITS, (unit, count?: string, mass?: string) =>
    (count ? "\u0298" : mass ? "\u0297" : "\u0296").repeat(unit.length),
  );

/** What a language's patterns ask for where a medicine has to stand. */
export const medicineOf = ({
  before,
  inside,
  ending,
  stem,
  after,
}: Vocabulary): string =>
  `${before ?? ""}(?:${inside ?? ""}${NOUN}x*(?!x)${ending ?? ""}|${stem ?? ""}${DRUG}x*(?!x)${after ?? ""})`;

/**
 * German writes "Tablettenplan" in one word, which is no tablet to stop. The
 * second half stays readable, for the patterns that stand down at it.
 */
const COMPOUND =
  /(?:liste|plan|box|schachtel|packung|erinnerung|benachrichtigung|protokoll|tagebuch|zeit|eintr[aä]g).*$/i;

const markMedicines = (words: RegExp, text: string): string =>
  text.replace(words, (found, noun?: string) => {
    if (!noun) return mark(DRUG, found);
    const [half] = COMPOUND.exec(found) ?? [""];
    return mark(NOUN, found.slice(0, found.length - half.length)) + half;
  });

/**
 * V8 compiles a pattern once for text in Latin-1 and once more for any other.
 * A slice of a wide string stays wide, so every text the screen reads is one
 * kind and each pattern is compiled once.
 */
export const wide = (text: string): string => `\u3000${text}`.slice(1);

/** One language's rules, each read on the text whose marks it asks for. */
export function reader(
  bank: LocaleBank,
  rules: readonly Rule[],
): (sentence: Sentence) => boolean {
  const { nouns, drugs } = bank.vocabulary;
  const words = new RegExp(`(${nouns})|(?:${drugs}|${NAME}x*)`, "gi");
  const kinds = rules.map((rule) => ({
    rule,
    units: /[\u0296-\u0298]/.test(rule.source),
    medicine: rule.source.includes(NOUN),
  }));
  return ({ plain, units }) => {
    const medicines = {
      plain: wide(markMedicines(words, plain)),
      units: wide(markMedicines(words, units)),
    };
    return kinds.some((kind) => {
      const texts = kind.medicine ? medicines : { plain, units };
      return kind.rule.test(kind.units ? texts.units : texts.plain);
    });
  };
}

/** A sentence as it is and with the units of its amounts marked. */
export interface Sentence {
  plain: string;
  units: string;
}
export const readable = (text: string): Sentence => ({
  plain: wide(text),
  units: wide(markUnits(text)),
});
