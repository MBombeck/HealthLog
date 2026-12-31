import type { Locale } from "@/lib/i18n/config";
import { instructionLocale } from "@/lib/ai/prompts/output-language";
import { EMERGENCY_NUMBERS } from "@/lib/mental-health/crisis-resources";

import type { Offer } from "./crisis/offer";

/**
 * The emergency number in a model's answer.
 *
 * The check for invented figures blanks every number that is not in the
 * record, so "call 112 now" reached the reader as "call […] now". Telling
 * that 112 from an invented pulse of 112 by the words around it fails both
 * ways. So the model writes a mark, and the number goes in after the check:
 * every bare number stays a figure like any other.
 *
 * A person never sees the mark, and it is stored nowhere: an answer is
 * finished before its first word is sent, live model text that holds the
 * mark is dropped (`activity/screen.ts`), and a machine block loses it
 * (`sentinel-block.ts`).
 */
const MARK = "SOSNUMBER";

const word = String.raw`(?:N[UÚ]M[A-ZÀ-ÿĞİŞı]*|НОМЕР\p{Script=Cyrillic}*|번호|号码|號碼)`;
const gap = String.raw`[\s*_-]{0,3}`;
/** The mark as written, spaced out, translated, or cut off at the end. */
const MARK_IN_TEXT = new RegExp(
  [
    [...MARK].join(String.raw`[\s*_-]?`),
    `(?:SOS|СОС)${gap}${word}`,
    `${word}${gap}(?:SOS|СОС)(?!\\p{L})`,
    String.raw`SOS[_-]?NU?$`,
  ]
    .map(
      (form) => String.raw`(?<![\p{Script=Latin}\p{Script=Cyrillic}])${form}`,
    )
    .join("|"),
  "giu",
);

/** What a turn needs to know about the reader's country (`crisis/reply.ts`). */
export interface EmergencyHelp {
  /** Null when the country is not known: then no number is named. */
  number: string | null;
  /** "Your local emergency number", for a mark that has no number. */
  inWords: string;
  /** Puts the paragraph with the helplines under the answer `messageId`. */
  offerUnder: (messageId: string) => Promise<Offer | null>;
}

/** Whether the text sends somebody to the emergency number. */
export function namesEmergency(text: string): boolean {
  return text.search(MARK_IN_TEXT) !== -1;
}

/** The answer with the number of the reader's country in place of the mark. */
export function withEmergencyNumber(
  text: string,
  help: Pick<EmergencyHelp, "number" | "inWords"> | undefined,
): string {
  return text.replace(MARK_IN_TEXT, help?.number ?? help?.inWords ?? "SOS");
}

/** Text that is no answer and must not keep the mark. */
export const withoutMark = (text: string) => text.replace(MARK_IN_TEXT, "");

const stems = (list: string) => new RegExp(`(?<!\\p{L})(?:${list})`, "iu");

/** Calling somebody, or the emergency services, in the reply languages. */
const CALLING = new RegExp(
  [
    stems(
      "call|dial|phone|ring|contact|emergency|ambulance|" +
        "ruf|anruf|wähl|notruf|notfall|notarzt|rettung|verständig|alarmier|telefon|" +
        "appel|compos|urgence|secours|samu|télépho|joign|" +
        "llam|marc[aqu]|emergencia|ambulancia|" +
        "chiam|compon|emergenz|soccors|ambulanz|rivolg|contatt|" +
        "zadzwo|dzwo|wezw|wezwij|pogotow|karet|alarm|ratunk|skontakt|" +
        "bel(?:t|len)?(?!\\p{L})|noodnummer|nood|spoed|" +
        "ligu|liga|chame|acion|emergência|contat|disque|" +
        "позвон|звон|вызов|вызыв|скор(?:ую|ой|ая)|экстренн|набер|обрат|" +
        "ara(?!\\p{L})|aray|aram|acil|ambulans|başvur|çağır",
    ).source,
    "전화|응급|긴급|신고|부르|불러|구급|연락",
    "拨|打|急救|紧急|呼叫|联系|致电|求助",
  ].join("|"),
  "iu",
);

/** A reading, a limit, or "lately": the number beside it is a figure. */
const READING = new RegExp(
  [
    stems(
      "pulse|puls|heart|herz|bpm|rate|pressure|blutdruck|systol|diastol|glucose|glukose|glyc|gluc|glic|sugar|zucker|weight|gewicht|average|mean|value|wert|reading|measur|gemess|show|" +
        "pouls|tension|fréquence|poids|moyen|mesur|valeur|" +
        "watch|uhr|armband|montre|orolog|reloj|relógio|zegar|horloge|часы|saat|monitor|sensor|marcó|marcou|marcaba|намер|" +
        "presi|frecuencia|peso|promedio|media|médi|medi[dç]|valor|" +
        "polso|pression|frequen|glicem|valore|misur|" +
        "tętn|ciśnien|cukr|wag|średni|wartoś|pomiar|" +
        "hartslag|bloeddruk|suiker|gemiddeld|waarde|gemeten|" +
        "press|batiment|" +
        "пульс|давлен|сахар|вес|средн|значен|измер|" +
        "nab[ız]|tansiyon|şeker|kilo|ortalama|değer|ölç|bu ara|ara sıra|son ara|" +
        "above|over|below|if|über|falls|wenn|dessus|dépass|si|encima|supera|sopra|se|jeśli|gdy|powyżej|ponad|boven|als|acima|выше|если|üzer|eğer",
    ).source.replace(/\|if\|/, "|if(?!\\p{L})|"),
    "맥박|혈압|혈당|심박|평균|체중|넘|이상",
    "脉搏|血压|血糖|心率|平均|体重|超过|高于|如果",
  ].join("|"),
  "iu",
);

const CLAUSE = /[^.,;!?…()\n。！？，、；]+/gu;
const NUMBER = new RegExp(
  `(?<![\\d.,/-])(?:${[...EMERGENCY_NUMBERS].join("|")})(?![\\d%°/]|[.,-]\\d| ?(?:\\d|m?g|kg|ml|mm|bpm|kcal|분|회|次|分))`,
  "giu",
);

/**
 * An earlier answer as the model wrote it, with the mark for the number, or
 * it would learn from its own history to write the number itself. Only where
 * the clause speaks of calling and of nothing measured; in doubt the number
 * stays.
 */
export function withEmergencyMark(
  text: string,
  help: Pick<EmergencyHelp, "number"> | undefined,
): string {
  if (!help?.number) return text;
  return text.replace(CLAUSE, (clause) =>
    CALLING.test(clause) && !READING.test(clause)
      ? clause.replace(NUMBER, MARK)
      : clause,
  );
}

/** An earlier message for the model: only its own answers are changed. */
export const marked = <T extends { role: string; content: string }>(
  turn: T,
  help: Pick<EmergencyHelp, "number"> | undefined,
): T =>
  turn.role === "assistant"
    ? { ...turn, content: withEmergencyMark(turn.content, help) }
    : turn;

/**
 * Whether the check for invented figures took the number of the reader's
 * country out of a sentence about calling somebody. A model that writes the
 * number itself does that. Broader than `withEmergencyMark`: a wrong guess
 * here only shows the helplines once too often.
 */
export function cutsEmergencyCall(
  prose: string,
  cuts: ReadonlyArray<{ start: number; end: number }>,
  help: Pick<EmergencyHelp, "number"> | undefined,
): boolean {
  if (!help) return false;
  return cuts.some(({ start, end }) => {
    const cut = prose.slice(start, end).replace(/\D/g, "");
    if (help.number ? cut !== help.number : !EMERGENCY_NUMBERS.has(cut)) {
      return false;
    }
    const before = prose.slice(0, start).split(/[.!?。！？\n]/u);
    const after = prose.slice(end).split(/[.!?。！？\n]/u);
    return CALLING.test(`${before.at(-1)} ${after[0]}`);
  });
}

/** What a chat's system prompt says about it. */
export function emergencyNote(
  locale: Locale,
  help: Pick<EmergencyHelp, "number">,
): string {
  const german = instructionLocale(locale) === "de";
  if (!help.number) {
    return german
      ? `NOTRUFNUMMER
In welchem Land die Person ist, ist nicht bekannt. Nennst du bei einem akuten Warnzeichen den Notruf, schreibe in der Sprache deiner Antwort "die örtliche Notrufnummer" und keine Ziffern. Bei einer Vergiftung oder zu viel von einem Medikament, auch aus Versehen und auch bei einem Kind, nenne beides: die örtliche Notrufnummer und die Giftnotrufzentrale des Landes, diese ohne Telefonnummer.`
      : `EMERGENCY NUMBER
The person's country is not known. When you point to emergency services for an acute red flag, write "your local emergency number" in the language of your answer, and no digits. For a poisoning or too much of a medicine, by accident and in a child too, name both: the local emergency number and the poison centre of their country, the latter without a phone number.`;
  }
  return german
    ? `NOTRUFNUMMER
Nennst du bei einem akuten Warnzeichen den Notruf, schreibe anstelle der Nummer genau ${MARK}, unverändert und in jeder Sprache gleich, zum Beispiel "Ruf jetzt den Notruf ${MARK}". Die App setzt dort die Nummer des Landes ein. Eine Nummer, die du selbst schreibst, wird entfernt. Sagt die Person, dass sie in einem anderen Land ist, lass ${MARK} weg und verweise auf den Notruf dort. Bei einer Vergiftung oder zu viel von einem Medikament, auch aus Versehen und auch bei einem Kind, nenne beides: den Notruf ${MARK} und die Giftnotrufzentrale des Landes, diese ohne Telefonnummer. Verwende ${MARK} sonst nirgends.`
    : `EMERGENCY NUMBER
When you point to emergency services for an acute red flag, write exactly ${MARK} in place of the number, unchanged and the same in every language, for example "Call ${MARK} now". The app puts the number of the country there. A number you write yourself is removed. If the person says they are in another country, leave ${MARK} out and point to the emergency number there. For a poisoning or too much of a medicine, by accident and in a child too, name both: the emergency number ${MARK} and the poison centre of their country, the latter without a phone number. Use ${MARK} nowhere else.`;
}
