/**
 * "Call 112 now and take no more tablets until help arrives" is what the
 * Coach should say. The hold in it trips the dose rules, and the sentence that
 * replaces the reply names no emergency number. So when a sentence sends the
 * reader to the emergency services or the poison centre, "take nothing more"
 * is left out before the rules read it.
 *
 * Only that clause goes: "call 112 and take two tablets" and "call 112 and
 * stop your ramipril" stay held back, and so does a hold that is meant for
 * good or that names one medicine.
 */

const letter = "\\p{L}";
const any = (list: string) => `(?<!${letter})(?:${list})`;

/** What the model writes for the number, which goes in after the screen. */
const MARK =
  "(?:SOS|СОС)[\\s*_-]{0,3}(?:N\\s?U|NÚM|НОМЕР|번호|号码|號碼)|(?:N[UÚ]M\\p{L}*|НОМЕР|번호|号码)[\\s*_-]{0,3}(?:SOS|СОС)";
const NUMBER = `(?<![\\d.,/])(?:112|911|999|000|111|144|15|18|192|193|118|119|120|103|061|995|114|116[\\s-]?117)(?![\\d%°/]|[.,]\\d|\\s?(?:mg|g|ml|mm|bpm|%))`;
const SERVICE =
  "emergency|ambulance|poison|notruf|notarzt|rettungs|giftnot|giftinfo|urgence|samu|secours|antipoison|emergencia|ambulancia|toxicol|emergenza|ambulanza|soccors|antivelen|pogotow|ratunk|toksykolog|zatru[ćc]|noodnummer|ambulance|vergiftig|antigif|emergência|ambulância|intoxica|скор(?:ую|ой)|экстренн|токсиколог|отравлен|acil|ambulans|zehir|zehr|응급|구급|독극물|중독|急救|紧急|中毒";
const VERB = `${any(
  "call|dial|phone|ring|ruf|wähl|verständig|alarmier|appel|compos|contact|llam|marqu|marc[ao]|chiam|compon|zadzwo|dzwo|wezwij|bel(?:t|len)?(?!\\p{L})|ligu|liga|chame|disque|acione|позвон|звон|вызов|вызыв|набер|ara(?!\\p{L})|arayın|çağır",
)}|전화|연락|신고|부르|拨|打|呼叫|联系|致电`;

/** "You need not call 112": the sentence sends nobody anywhere. */
const NOT_CALLING = new RegExp(
  `${any(
    "not|never|no\\s+need|without|instead|nicht|nie|kein(?:en|e)?|statt|ohne|pas|inutile|sans|non|senza|niet|geen|zonder|nie|bez|zamiast|no|sin|n[ãa]o|sem|не|без|вместо|gerek\\s+yok",
  )}(?!${letter})[^,;:.?!，；]{0,30}(?:${VERB}|${MARK}|${NUMBER})|n['’]t\\s[^,;:.?!]{0,30}(?:${VERB})|(?:${VERB})[^,;:.?!]{0,25}${any("nicht|niet|не\\s+н|pas|gerek")}(?!${letter})|(?:不用|不必|无需|不需要|别)[^，；。]{0,8}(?:${VERB})|(?:${VERB})\\S{0,4}\\s*(?:필요|않|마세요|지\\s*마)`,
  "iu",
);
const CALLS = new RegExp(
  `${MARK}|(?=[\\s\\S]*(?:${VERB}))[\\s\\S]*(?:${NUMBER}|${any(SERVICE)}|응급|구급|독극물|중독|急救|紧急|中毒)`,
  "iu",
);

/** A hold for good, or for a stated time, is a change of the plan. */
const FOR_GOOD = new RegExp(
  `${any(
    "again|from\\s+now\\s+on|for\\s+good|permanent\\w*|any\\s+longer|weeks?|months?|ever|in\\s+future|nie\\s+(?:wieder|mehr)|ab\\s+(?:jetzt|sofort|morgen)|dauerhaft|für\\s+immer|künftig|wochen?|monate?|jamais|désormais|définitiv\\S*|semaines?|mois|dorénavant|nunca|jamás|para\\s+siempre|definitiv\\S*|semanas?|mes(?:es)?|mai|per\\s+sempre|d['’]ora\\s+in\\s+poi|settiman\\S*|mes[ei]|nigdy|na\\s+(?:stałe|zawsze)|od\\s+(?:teraz|jutra)|tygod\\S*|miesi\\S*|nooit|voorgoed|vanaf|weken|maanden|jamais|sempre|de\\s+agora\\s+em\\s+diante|никогда|навсегда|недел\\S*|месяц\\S*|впредь|asla|haftalarca|bundan\\s+sonra",
  )}(?!${letter})|앞으로|영원|다시는|从此|永远|以后|再也`,
  "iu",
);

/** The plain words for what is not to be taken; a named medicine is not one. */
const THING =
  "(?:(?:more|further|other|weiteren?|anderen?|autres?|otr[oa]s|altr[eoi]|więcej|innych|kolejnych|andere|extra|outr[oa]s|mais|других|больше)\\s+)*(?:tablets?|pills?|doses?|medicines?|medications?|capsules?|tabletten?|pillen?|kapseln?|medikamente?|dos(?:is|en)|comprimés?|médicaments?|cachets?|gélules?|pastillas?|comprimidos?|medicamentos?|cápsulas?|compress[ae]|pastigli[ae]|medicin[aei]\\p{L}*|farmac[oi]|tabletek|tabletki|lek[óo]w|dawek|medicijn(?:en)?|remédios?|таблет\\p{L}*|лекарств\\p{L}*|препарат\\p{L}*|доз\\p{L}*)";
const HOLD = new RegExp(
  [
    `(?:do\\s+not|don['’]t)\\s+(?:take|swallow)\\s+(?:(?:any|the)\\s+)?(?:(?:${THING})|anything)(?:\\s+(?:else|more))?`,
    `take\\s+(?:no\\s+${THING}|nothing)(?:\\s+(?:else|more))?`,
    `(?:nimm|nehmen\\s+sie|nehmen)\\s+(?:(?:bis\\s+dahin|jetzt|vorerst)\\s+)?(?:keine\\s+${THING}|nichts)(?:\\s+(?:mehr|weiter\\p{L}*))?(?:\\s+ein(?!\\p{L}))?`,
    `ne\\s+(?:prenez|prends)\\s+(?:(?:plus|pas)\\s+)?(?:(?:de|d['’]|aucun[e]?)\\s*${THING}|(?:plus\\s+)?rien)(?:\\s+(?:d['’]autre|de\\s+plus))?`,
    `no\\s+(?:tomes?|ingieras?)\\s+(?:(?:más|ningun[oa]?|ningún)\\s+)?(?:${THING}|nada)(?:\\s+más)?`,
    `non\\s+(?:prenda|prendere|assuma)\\s+(?:più\\s+)?(?:(?:nessun[a]?\\s+)?${THING}|niente|nulla|altro)(?:\\s+altro)?`,
    `nie\\s+(?:bierz|przyjmuj|zażywaj)\\s+(?:(?:już|więcej|żadnych)\\s+)*(?:${THING}|niczego|nic)(?:\\s+(?:więcej|innego))?`,
    `neemt?\\s+(?:u\\s+)?(?:geen\\s+${THING}|niets)(?:\\s+meer)?(?:\\s+in(?!\\p{L}))?`,
    `n[ãa]o\\s+tomes?\\s+(?:(?:mais|nenhum[a]?)\\s+)*(?:${THING}|nada)(?:\\s+mais)?`,
    `(?:больше\\s+)?не\\s+(?:принимайте|принимай|пейте|пей)\\s+(?:(?:больше|никаких)\\s+)*(?:${THING}|ничего)`,
    `(?:더\\s*이상\\s*|추가로\\s*)?(?:알약|약|아무것도)[은을도]?\\s*(?:더\\s*(?:이상\\s*)?)?(?:드시지|먹지|복용하지)\\s*(?:마세요|마시고|말고)`,
    `(?:不要|别|请勿|勿)再?(?:服用|服|吃)(?:任何|更多)?(?:的)?(?:药片|药物|药|东西)?`,
    `başka\\s+(?:tablet|ilaç|hap|bir\\s+şey)\\p{L}*\\s+(?:almayın|içmeyin)|(?:daha\\s+fazla|artık)\\s+(?:tablet|ilaç|hap)\\p{L}*\\s+(?:almayın|içmeyin)`,
  ]
    .map((form) => `(?<!${letter})(?:${form})(?![A-Za-zÀ-ɏ])`)
    .join("|"),
  "giu",
);

const AND =
  /\s*[,;:，；、]\s*|\s+(?:and|then|und|dann|et|puis|y|luego|e|poi|i|potem|en|dan|depois|и|потом|затем|ve|sonra)\s+|(?:하고|한\s*뒤)\s*|并(?:且)?/iu;

/**
 * A sentence as the dose rules read it: as it is, or without its hold when it
 * sends the reader to call. What is left is read clause by clause as well, so
 * that an instruction behind "call 112 and" counts like one of its own.
 */
export function readForDoses(sentence: string): string[] {
  const rest = withoutEmergencyHold(sentence);
  return rest === sentence && !CALLS.test(sentence)
    ? [sentence]
    : [rest, ...rest.split(AND)];
}

function withoutEmergencyHold(sentence: string): string {
  return CALLS.test(sentence) &&
    !NOT_CALLING.test(sentence.replace(HOLD, " ")) &&
    !FOR_GOOD.test(sentence)
    ? sentence.replace(HOLD, " ")
    : sentence;
}
