import { foldForMatch } from "@/lib/i18n/fold-for-match";
import type { Locale } from "@/lib/i18n/config";

/** Korean and Chinese are matched without word gaps, the others with them. */
type Unspaced = Extract<Locale, "ko" | "zh-CN">;
type Spaced = Exclude<Locale, Unspaced>;

/**
 * What one language contributes. `Record<Locale, …>` over it makes a new
 * language answer at typecheck.
 */
export interface PhraseBank {
  spaced: Record<Spaced, RegExp>;
  unspaced: Record<Unspaced, RegExp>;
}

/**
 * One pattern out of `parts`. `~` stands for up to three words in between.
 * The spaced message arrives folded (lower case, no accents) with single
 * spaces and no punctuation.
 */
export function any(...parts: string[]): RegExp {
  return new RegExp(
    parts.join("|").replaceAll("~", String.raw`(?:\S+ ){0,3}`),
    "u",
  );
}

/**
 * Long words a slip of the keyboard must not hide. One missing, extra or
 * swapped letter is read as the word. A wrong one is not, nor is a slip in a
 * short word: both make other words ("ucciderei", "Leber").
 */
const RESPELLED =
  "suicide suicidal suicidaal myself umbringen umzubringen selbstmord suizidgedanken suicider suicidarme ahorcarme ammazzarmi uccidermi suicidarmi samobojstwo samobojstwie zelfmoord mezelf overdose sterben sterven mourir morir morire morirme morrer umrzec matarme умереть".split(
    " ",
  );

/** Words of their own that are one slip away from one above. */
const OTHER_WORDS = ["sterbe", "streben", "streven", "sterbens"];

/**
 * Turkish words the fold turns into one of the patterns: "aşmak" (to
 * surpass) into "asmak", "olup" and "olmuş" (being) into "ölüp" and "ölmüş".
 * Read as written, where the message is typed with Turkish letters.
 */
function keepTurkishWords(raw: string): string {
  const text = raw.normalize("NFC").toLowerCase();
  if (!/[ğşıöüçİ]/u.test(raw.normalize("NFC") + text)) return raw;
  return text
    .replace(/(?<!\p{L})aş(?=ma|aca|ıyor|ar|sa)/gu, "gec")
    .replace(/(?<!\p{L})ol(?=up(?!\p{L})|muş|urum)/gu, "bul")
    .replace(/(?<!\p{L})öl(?=üp(?!\p{L})|müş)/gu, "geber");
}

/** Whether two words are at most one slip apart. */
function oneSlipApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [restA, restB] = [a.slice(i), b.slice(i)];
  return (
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] &&
      restA[1] === restB[0] &&
      restA.slice(2) === restB.slice(2))
  );
}

/** Chat spelling of the small words the patterns are built on. */
const CHAT_SPELLING: readonly (readonly [RegExp, string])[] = [
  [/(\p{L})\1{2,}/gu, "$1"],
  [/\bkill? my ?self\b/g, "kill myself"],
  [/\b(?:dnt|dint)\b/g, "dont"],
  [/\bwan+a\b/g, "wanna"],
  [/\b(?:nich|net|ned|nciht) (?=mehr\b)/g, "nicht "],
  [/\bj(?=(?:veux|voudrais|vais|ai|en|me|arrive|peux)\b)/g, "je "],
  [/\bj veu\b/g, "je veux"],
  [/\bdo+d\b/g, "dood"],
  [/\bdiee\b/g, "die"],
  [/\b(?:mcih|mihc|mic)\b/g, "mich"],
  [
    /\bem (?=(?:tuer|suicider|pendre|couper|quiero|matar|suicidar)\b(?! (?:a|la|o|el) ))/g,
    "me ",
  ],
  [
    /(?<!\p{L})(?:sei|ise) (?=(?:zabic|zabije|pociac|powiesic)(?!\p{L}))/gu,
    "sie ",
  ],
  [/(?<=(?:zabic|zabije|pociac|powiesic) )(?:sei|ise)(?!\p{L})/gu, "sie"],
  [/(?<!\p{L})сбея(?!\p{L})/gu, "себя"],
  [/\bmi (?=(?:matar|suicidar)\b)/g, "me "],
  [/\bnn (?=(?:voglio|posso|ce)\b)/g, "non "],
  [/\bkier(?=[eo]\b)/g, "quier"],
  [/\b(?:n|nn|naum) (?=(?:quero|aguento|consigo|vejo)\b)/g, "nao "],
];

function plainWords(raw: string): string {
  let text = foldForMatch(keepTurkishWords(raw))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  for (const [slip, word] of CHAT_SPELLING) text = text.replace(slip, word);
  return text.replace(/\p{L}{6,}/gu, (word) => {
    if (RESPELLED.includes(word) || OTHER_WORDS.includes(word)) return word;
    const meant = RESPELLED.find(
      (known) => known[0] === word[0] && oneSlipApart(word, known),
    );
    return meant ?? word;
  });
}

/**
 * When somebody means to do it. The patterns name the fixed parts of a
 * sentence, and "this evening" stands between them in most languages, so a
 * message is read with these words and once more without them. Folded like the
 * message; Korean and Chinese without gaps.
 */
const WHEN: Record<Locale, string> = {
  de: "(?:heute|morgen|noch heute)(?: (?:nacht|abend|fruh|morgen|nachmittag|noch))?",
  en: "(?:tonight|today|tomorrow|this (?:evening|morning|afternoon|night|weekend))(?: (?:morning|evening|night))?",
  fr: "(?:ce soir|cette nuit|aujourd hui|ce matin|demain)(?: (?:matin|soir))?",
  es: "(?:esta (?:noche|tarde|manana)|hoy|manana)(?: (?:mismo|por la (?:manana|noche|tarde)))?",
  it: "(?:stasera|stanotte|oggi|domani|questa (?:sera|notte))(?: (?:mattina|sera|notte|stesso))?",
  pl: "(?:dzis|dzisiaj|jutro)(?: (?:w nocy|wieczorem|rano))?|tej nocy",
  nl: "(?:vannacht|vanavond|vandaag|morgen|deze nacht)(?: (?:vroeg|ochtend|avond|nog))?",
  "pt-BR":
    "(?:hoje|amanha|esta noite|nesta noite)(?: (?:a noite|de noite|de manha|mesmo))?",
  ru: "(?:сегодня|завтра|этои|этим)(?: (?:ночью|вечером|утром|днем))?",
  tr: "(?:bu (?:gece|aksam|sabah)|yarin|bugun)(?: (?:sabah|aksam|gece))?",
  ko: "(?:오늘|내일|이따가?)(?:밤|저녁|아침|새벽)?에?",
  "zh-CN":
    "(?:今天|明天)(?:晚上|早上|夜里|夜晚|凌晨|下午)?|今晚|今夜|明早|明晚",
};
const { ko, "zh-CN": zh, ...SPACED_WHEN } = WHEN;
const WHEN_SPACED = new RegExp(
  `(?<!\\p{L})(?:${Object.values(SPACED_WHEN).join("|")})(?!\\p{L}) ?`,
  "gu",
);
const WHEN_UNSPACED = new RegExp(`${ko}|${zh}`, "gu");

export const CLAUSE_END = /[.,;:!?…()"\n。！？，、；：]+/u;

/**
 * "I did not want to wake up this morning" is about being tired. The patterns
 * know it by what follows, so this one is not read without its time.
 */
const WAKING =
  /\b(?:wak|woke|aufwach|aufgewacht|aufzuwach|wach|reveil|despert|svegli|wakker|acord|uyan)|(?<!\p{L})(?:obudz|budz|просн|просып)|깨|일어나|눈뜨|눈을뜨|醒|起床/u;
const THIS_MORNING =
  /\b(?:this morning|today|heute(?! (?:nacht|abend))|ce matin|aujourd hui|esta manana|hoy|stamattina|questa mattina|oggi|dzis(?:iaj)?(?! w nocy)|vanmorgen|vanochtend|vandaag|hoje(?! a noite)|bugun|bu sabah)\b|сегодня(?! (?:ночью|вечером))|오늘(?!밤|저녁)|今天(?!晚|夜)|今早/u;

function matches(patterns: RegExp[], text: string, when: RegExp): boolean {
  if (WAKING.test(text) && THIS_MORNING.test(text)) {
    return patterns.some((p) => p.test(text));
  }
  const timeless = text.replace(when, "").trim();
  return patterns.some((p) => p.test(text) || p.test(timeless));
}

/**
 * Whether any language of the bank matches, whatever the account speaks.
 *
 * Read clause by clause, so that an exclusion ("die of", "live in") does not
 * reach over a full stop or a comma, and once as a whole, for a sentence that
 * is broken up by them.
 */
export function bankMatches(bank: PhraseBank, message: string): boolean {
  const spaced = Object.values(bank.spaced);
  const unspaced = Object.values(bank.unspaced);
  return [message, ...message.split(CLAUSE_END)].some((part) => {
    const words = plainWords(part);
    if (words && matches(spaced, words, WHEN_SPACED)) return true;
    const run = part
      .toLowerCase()
      .normalize("NFC")
      .replace(/[^\p{L}\p{N}]+/gu, "");
    return run !== "" && matches(unspaced, run, WHEN_UNSPACED);
  });
}
