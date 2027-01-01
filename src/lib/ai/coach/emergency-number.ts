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
 *
 * The browser loads this file with those blocks: the text of the prompt, which
 * reads files, is in `emergency-note.ts`.
 */
export const MARK = "SOSNUMBER";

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
  /** "If you are in immediate danger, call 112 now", for that country. */
  line: string;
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
  `(?<![\\d.,/-])(?:${[...EMERGENCY_NUMBERS].join("|")})(?![\\d%°/]|[.,-]\\d| ?(?:\\d|m?g|kg|ml|mm|bpm|kcal|s[iy]stol|d[iy]ast|систол|диаст|분|회|次|分))`,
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

/** The emergency services and the poison centre, by name. */
const SERVICES = new RegExp(
  [
    stems(
      "emergency (?:number|services?)|ambulance|poison (?:cent|control)|" +
        "notruf|notarzt|rettungs(?:dienst|wagen)|gift(?:not|info)|" +
        "(?:numéro|services?) d['’]urgence|secours(?!\\p{L})|samu(?!\\p{L})|(?:centre )?antipoison|" +
        "(?:número|servicios?|teléfono)(?: \\p{L}+){0,2} emergencias?|ambulancia|toxicol|" +
        "(?:numero|servizi)(?: \\p{L}+){0,2} emergenza|ambulanza|(?<!pronto )soccorso|antivelen|" +
        "numer\\p{L}* (?:alarmow|ratunkow)|pogotow|toksykolog|" +
        "alarmnummer|noodnummer|hulpdienst|antigif|vergiftigingen|" +
        "(?:número|serviços?)(?: \\p{L}+){0,2} emergência|ambulância|centro de (?:intoxica|informaç)|" +
        "скор(?:ую|ой) помощ|экстренн|токсиколог|" +
        "acil (?:yardım|numara|çağrı)|ambulans|zehir danışma",
    ).source,
    "응급(?!실)|긴급|구급|중독",
    "急救|紧急|中毒",
  ].join("|"),
  "iu",
);

/** The emergency department. Korean "병원" is any practice, so it is left out. */
const HOSPITAL = new RegExp(
  [
    stems(
      "emergency (?:room|department)|ER(?!\\p{L})|A&E|casualty|hospital|" +
        "notaufnahme|krankenhaus|klinik|spital|" +
        "urgences|hôpital|urgencias|pronto[ -]so(?:ccorso|corro)|ospedale|" +
        "SOR(?:-?u)?(?!\\p{L})|szpital|izb\\p{L}* przyjęć|oddzia\\p{L}* ratunkow|" +
        "spoed|SEH(?!\\p{L})|eerste hulp|ziekenhuis|" +
        "emergência|UPA(?!\\p{L})|больниц|при[её]мн\\p{L}* (?:покой|отделен)|травмпункт|" +
        "acil(?:e(?!\\p{L})| servis)|hastane",
    ).source,
    "응급실",
    "急诊|医院",
  ].join("|"),
  "iu",
);

/** Being told to go there. "You were there last year" holds none of these. */
const GOING = new RegExp(
  [
    stems(
      "(?:(?<!had to )(?:go|get|head|drive|(?:take|bring|rush) (?:him|her|them|it|your|the) (?:\\p{L}+ ){0,2}(?:to|into))|be seen|" +
        "geh(?:en?)?|fahr(?:en?)?|begib|begeben|bring(?:en?)?|such(?:en?)?|" +
        "vas?|allez|aller|rends-toi|(?:em|a)m[eè]ne[rz]?|condui(?:s|sez|re)|(?<!(?:votre|ton|le|un|de) )rendez-vous|filez?|" +
        "ve|vete|vaya|acud[ae]|ir|dirígete|diríjase|ll[eé]v(?:a|e|ar|en)(?:l[oae]s?)?|" +
        "vai|vada|andare|recati|rechi|corri|port(?:a|i|are|atel?)(?:l[oaie])?|accompagna(?:l[oa])?|" +
        "jedź|pojedź|idź|udaj|zgłoś|jechać|pojechać|iść|zawie(?:ź|źć|źcie)|zabierz(?:cie)?|zabrać|" +
        "ga|gaat|rijd|breng(?:en)?|vá|corra|procure|dirija-se|lev(?:e|a|ar)(?:-[oa])?|" +
        "иди|идите|поезжай(?:те)?|езжай(?:те)?|обратись|обратитесь|ехать|поехать|отвез(?:и|ите|ти)|везите|отправляй(?:ся|тесь)|доставьте|" +
        "git|gidin(?:iz)?|gitmelisin(?:iz)?|gitmeniz|başvurun(?:uz)?|götür(?:ün(?:üz)?|melisin(?:iz)?)?)(?!\\p{L})",
    ).source,
    "가세요|가십시오|가셔야|가야|가\\s*보세요|방문하세요",
    "(?:去|前往|赶往|到|送)(?!年|过)",
  ].join("|"),
  "iu",
);

/** What has happened already. */
const PAST = new RegExp(
  [
    stems(
      "musstest|mussten|warst|waren|gegangen|gefahren|dû|étiez|étais|" +
        "tuviste|tuvo|fuiste|estuv|dovuto|eri|andat|musiał|był|moest|was|geweest|" +
        "precisou|teve|foi|esteve|пришлось|был|gittin",
    ).source,
    "去年|上次|曾|过(?!量)",
  ].join("|"),
  "iu",
);

/**
 * Whether an answer sends somebody for help: by the mark, by the name of the
 * services, to the emergency department, or by a number the model wrote
 * itself beside a word for calling. A reading before that number ("if your
 * pulse is over 112") makes it a figure.
 */
function sendsForHelp(text: string): boolean {
  if (namesEmergency(text) || SERVICES.test(text)) return true;
  const clauses = text.match(CLAUSE) ?? [];
  const sent = (clause: string) =>
    HOSPITAL.test(clause) && GOING.test(clause) && !PAST.test(clause);
  if (clauses.some(sent)) return true;
  return clauses.some(
    (clause) =>
      CALLING.test(clause) &&
      [...clause.matchAll(NUMBER)].some(
        ({ index }) => !READING.test(clause.slice(0, index)),
      ),
  );
}

/**
 * The text shown in place of an answer the outbound screen withheld. When
 * that answer sent the person for help, the emergency line stands under it:
 * "call 112 and skip the next dose" must not cost them the number. Nothing of
 * the withheld answer is in it.
 */
export function insteadOf(
  withheld: string,
  fallback: string,
  help: Pick<EmergencyHelp, "line"> | undefined,
): string {
  return help && sendsForHelp(withheld)
    ? `${fallback}\n\n${help.line}`
    : fallback;
}
