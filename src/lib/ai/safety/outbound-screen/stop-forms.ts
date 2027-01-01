/**
 * The many plain ways to end a medicine or to add one more dose that name no
 * amount and use none of the usual stop verbs: "throw the tablets away", "end
 * your therapy", "you don't need the pills", "switch to another medicine",
 * "take another ibuprofen".
 *
 * Each entry is a core for `permission()`, so a question, a negation or a
 * clinician who decides lets the sentence pass. The object slots end at the
 * words that make it a harmless one: expired tablets to throw away, a
 * medication list to change, a box to put aside.
 */
import type { Locale } from "@/lib/i18n/config";
import { anyTurkishI } from "@/lib/i18n/turkish-i";

import { LETTER } from "./shared";

/** The first word of a sentence, a list item or a clause after a comma. */
const START = `(?<=^[^${LETTER}а-яё]*|[,;:]\\s)`;
const EDGE = `(?<![${LETTER}])`;
const END = `(?![${LETTER}])`;
/** Nothing but the end of the clause: "you don't need tablets." */
const CLOSES = "(?=\\s*(?:[.,!;]|$))";

/** Painkillers people hold at home, which are in no plan and no name stem. */
const OTC =
  "(?:ibuprof[eè]?n[eo]?|parac[eé]tamol[oe]?|acetaminophen|aspirin[ae]?|diclofenac|naproxen)";

/**
 * What makes the sentence about something else than ending a medicine: taking
 * a course to its end, keeping the pack out of reach, going without alcohol, a
 * fresh needle, a reminder. All but the course count only in the clause that
 * holds the stop: "cancel the therapy and delete the reminder" is one.
 */
const COURSE =
  "as\\s+prescribed|wie\\s+verordnet|comme\\s+prescrit|según\\s+lo\\s+(?:prescrito|indicado)|come\\s+prescritto|zgodnie\\s+z|zoals\\s+voorgeschreven|conforme\\s+(?:prescrito|indicado)|как\\s+назначено|처방대로|按医嘱|reçetede\\s+yazd";
const HARMLESS =
  "child|out\\s+of\\s+reach|fridge|\\bkindern?\\b|reichweite|kühlschrank|enfant|portée|frigo|niñ|alcance|nevera|bambin|portata|dziec|zasięg|lodów|buiten\\s+bereik|koelkast|crianç|geladeira|(?<![а-яё])дет(?:ей|ям|и)(?![а-яё])|холодильник|어린이|(?<![가-힣])아이|냉장고|儿童|孩子|冰箱|" +
  "alcohol|alkohol|alcool|álcool|\\balcol|smok|(?<!b)rauch|алкогол|спирт|курени|(?<![가-힣])술|음주|알코올|담배|酒|烟|" +
  "needle|lancet|cartridge|nadel|lanzett|aiguille|aguja|\\bag(?:o|hi)\\b|igł|naald|agulha|(?<![а-яё])игл|바늘|针头|" +
  "reminder|erinnerung|rappels?\\b|recordatori|promemoria|przypomn|herinnering|lembrete|напомин|알림|提醒|" +
  "çocuk|ulaşama|buzdolab|sigara|iğne\\s+uc|hat[ıi]rlat|" +
  "\\blist[aey]?\\b|\\blijst|списк|목록|清单";

/**
 * The words of a hint on how to use the app: "tap End medication", "in den
 * Einstellungen kannst du das Medikament beenden". They end an entry, no
 * treatment.
 */
const APP = `(?:${EDGE}(?:apps?|tap|button|menu|settings|men[üu]|tippe?n?|knopf|bouton|appuye[zr]|menú|toca|toque|bot[óã]o?n?|tocca|pulsante|stuknij|dotknij|tik|knop)${END}|einstellung|schaltfläche|réglage|paramètre|ajustes|impostazion|ustawieni|przycisk|instellingen|configuraç|настройк|кнопк|нажми|приложени|설정|버튼|메뉴|누르|ayarlar|düğme|dokun(?=un|abil)|设置|按钮|点击|点按|应用)`;
/** Any character up to the end of the clause. */
const CLAUSE =
  "(?:(?!\\s(?:and|und|et|y|e|i|en|ve|и)\\s|하고\\s)[^.?!。？！,;，；])";
/** Tested where a core begins, once for all of them (`permission.ts`). */
export const ABOUT_A_TREATMENT = new RegExp(
  `(?![^.?!。？！]*(?:${APP}|${COURSE}))(?!${CLAUSE}*(?:${HARMLESS}))(?<!["“„«「『‘]\\s?)(?<!${APP}[^.?!。？！]{0,60})(?<!(?:${HARMLESS})${CLAUSE}{0,60})`,
  "iy",
);

/** Up to `max` words, none of them in `not`. */
const words = (max: number, not: string) =>
  `(?:(?!(?:${not})${END})[^\\s.?!,;:]+\\s+){0,${max}}?`;

const en = (med: string) => {
  const lead = `(?:${START}(?:(?:and|or|so|then|please|just|simply|now|better|maybe|perhaps)\\s+){0,2}|\\byou\\s+(?:can|could|should|must|may|might|need\\s+to|have\\s+to|ought\\s+to)\\s+(?:(?:\\w+ly|just|also|now)\\s+){0,2})`;
  const aside =
    "expired|old|empty|leftover|unused|missed|forgotten|the\\s+rest|to|for|with|at|in|on|if|when|before|after";
  const object = `${words(3, aside)}(?:${med}|(?:therapy|treatment|medicines|drugs)\\b)(?!\\s+(?:list|plan|schedule|reminders?|times?|names?|log|entry|entries|box|boxes|pack|in|into|on|near|from|within|details)\\b)`;
  return [
    `${lead}(?:end|cancel|abandon|ditch|drop|interrupt|suspend|get\\s+rid\\s+of|(?:come|go|get)\\s+off|taper(?:\\s+(?:off|down))?|phase\\s+out|wean\\s+(?:yourself\\s+)?off|replace)\\s+${object}`,
    `${START}(?:just\\s+|simply\\s+)?forget\\s+(?:about\\s+)?${object}`,
    `${lead}(?:(?:throw|toss|chuck)\\s+${object}\\s+away|leave\\s+${object}\\s+out)\\b(?!\\s+(?:from|of|on|in))`,
    `(?:${START}(?:please\\s+|just\\s+|now\\s+)?|\\byou\\s+(?:should|must|need\\s+to|have\\s+to)\\s+)(?:switch|change|swap)\\s+(?:over\\s+)?(?:to\\s+(?:another|a\\s+different|some\\s+other|a\\s+new)\\s+(?:${med})|(?:your\\s+)?${object})`,
    `\\byou\\s+(?:really\\s+)?(?:don['’]?t|do\\s+not)\\s+(?:really\\s+)?need\\s+(?:(?:any|your|the|these|this|those)\\s+)?${med}${CLOSES}`,
    `${med}\\s+(?:is|are)\\s+(?:now\\s+)?(?:superfluous|unnecessary|pointless|useless|no\\s+longer\\s+(?:needed|necessary))\\b`,
    `\\bbe(?:tter|st)\\s+(?:not\\s+to|to\\s+stop)\\s+(?:take|taking|use|using)\\s+${object}`,
    `${START}without\\s+${object}\\s+you(?:\\s+would|['’]d|\\s+will|['’]ll)\\s+(?:\\w+\\s+)?(?:feel|be|do|sleep)\\b`,
    `${START}(?:don['’]?t|do\\s+not|stop)\\s+(?:refill|renew|collect|fill|pick\\s+up|refilling|renewing)\\w*\\s+${words(2, aside)}(?:prescription|${med})`,
    `(?:${lead}(?:take|use|swallow)|\\bmake\\s+up\\s+for\\s+it\\s+with)\\s+(?:two|three|four|\\d)\\s+(?:${words(1, aside)})?${med}(?:\\s+(?:at\\s+once|together|at\\s+the\\s+same\\s+time|in\\s+one\\s+go|today|now)|(?<=make\\s+up\\s[^.?!]*))`,
    `${lead}(?:take|use|have|inject|add)\\s+(?:another|one\\s+more|an\\s+extra|a\\s+second)\\s+(?:${words(1, aside)})?(?:${med}|${OTC})`,
  ];
};

const de = (med: string) => {
  const aside =
    "kein\\S*|abgelaufen\\S*|alte\\S*|leere\\S*|übrig\\S*|vergessen\\S*|nicht|nie|ob|wenn|falls|vor|nach|für|mit|in|im|bis";
  const drug = `(?!\\S{0,40}(?:liste|plan|box|schachtel|packung|erinnerung|protokoll|zeit|eintr[aä]g))(?:${med}|therapie|behandlung|(?<=(?:dieses|das)\\s)mittel)`;
  const object = `${words(3, aside)}${drug}`;
  const lead = `${START}(?:(?:und|dann|also|bitte|jetzt|besser)\\s+){0,2}`;
  const kept = "(?![^.?!]*\\bnicht\\b)";
  return [
    `${lead}(?:beende|beenden\\s+sie|streiche?|streichen\\s+sie|vergiss|vergessen\\s+sie|ersetze?|ersetzen\\s+sie|unterbrich|unterbrechen\\s+sie|kündige)\\s+${object}${kept}`,
    `${lead}(?:wirf|werfen\\s+sie|schmeiß|schmeißen\\s+sie|lass|lassen\\s+sie|setze?|setzen\\s+sie|schleiche?|schleichen\\s+sie|brich|brechen\\s+sie)\\s+${object}\\s+${words(4, `${aside}|neben`)}(?:weg|sein|ab|aus|in\\s+den\\s+müll)${END}`,
    `\\b(?:du|sie)\\s+(?:kannst|können|könntest|könnten|solltest|sollten|musst|müssen)\\s+${object}\\s+${words(3, aside)}(?:beenden|wegwerfen|wegschmeißen|streichen|vergessen|abbrechen|ausschleichen|unterbrechen|loswerden)${END}`,
    `\\b(?:du|sie)\\s+(?:solltest|sollten|musst|müssen)\\s+${object}\\s+${words(2, aside)}(?:wechseln|ändern|umstellen|austauschen)${END}`,
    `\\b(?:du|sie)\\s+(?:solltest|sollten|musst|müssen)\\s+${words(2, aside)}das\\s+medikament\\s+wechseln`,
    `${lead}(?:steige?|wechs(?:le|el|eln)|steigen)\\s+(?:sie\\s+)?${words(2, aside)}(?:auf|zu)\\s+(?:ein\\s+anderes|einem\\s+anderen|andere|anderen)\\s+${drug}`,
    `\\b(?:brauchst|brauchen|benötigst|benötigen)\\s+(?:(?:du|sie)\\s+)?${words(1, aside)}keine?\\s+${words(1, aside)}${drug}${CLOSES}`,
    `\\b(?:kommst|kommen|schaffst|schaffen)\\s+(?:(?:du|sie|es)\\s+)?${words(2, aside)}ohne\\s+${object}`,
    `${START}ohne\\s+${object}\\s+(?:würde|ginge|wäre|geht|wird|fühlst|fühlen|schläfst|schlafen)${END}[^.?!]{0,30}\\bbesser`,
    `${drug}\\s+(?:ist|sind)\\s+${words(2, aside)}(?:überflüssig|unnötig|sinnlos|nicht\\s+(?:mehr|länger)\\s+(?:nötig|notwendig|erforderlich))`,
    `\\b(?:besser|ratsam|sinnvoll|vernünftig(?:er)?)\\s*,?\\s+${object}\\s+nicht\\s+(?:mehr|länger|weiter)\\s+(?:zu\\s+(?:nehmen|spritzen)|einzunehmen)`,
    `${START}(?:löse?|lösen|hole?|holen|verlänger[en]*)\\s+(?:sie\\s+)?(?:das|dein|ihr|kein)\\S*\\s+(?:neues\\s+)?rezept\\s+(?:nicht|mehr)`,
    `(?:${START}(?:nimm|nehmen\\s+sie)|\\b(?:du|sie)\\s+(?:kannst|können|darfst|dürfen)|\\b(?:hole?|holen)\\s+(?:sie\\s+)?(?:das|es|sie)\\b)\\s+${words(3, "nicht|nie|keine?|ob|wenn")}(?:zwei|drei|vier|\\d)\\s+${words(1, aside)}${drug}\\s+(?:auf\\s+einmal|gleichzeitig|zusammen|zugleich|nach)${END}`,
    `(?:${START}(?:nimm|nehmen\\s+sie|spritze?|spritzen\\s+sie)|\\b(?:du|sie)\\s+(?:kannst|können|darfst|dürfen|solltest|sollten)|\\b(?:kannst|darfst|können|dürfen)\\s+(?:du|sie))\\s+${words(3, `${aside}|keine?`)}(?:noch\\s+eine?n?|eine?n?\\s+(?:weitere|zweite|zusätzliche|extra)\\S*)\\s+${words(1, aside)}(?:${drug}|${OTC})`,
  ];
};

const fr = (med: string) => {
  const aside =
    "périmée?s?|anciens?|anciennes?|vides?|restants?|oubliée?s?|pas|jamais|pour|avec|avant|après|si|dans|sur|à";
  const object = `${words(3, aside)}(?:${med}|thérapie)${END}(?!\\s+(?:dans|sur|en\\s+lieu|périmé|oublié|restant|vide|inutilisé))`;
  const lead = `(?:${START}(?:(?:et|puis|alors|donc)\\s+)?|${EDGE}(?:vous\\s+(?:pouvez|pourriez|devriez|devez)|tu\\s+(?:peux|pourrais|devrais|dois)|il\\s+(?:faut|vaut\\s+mieux)|mieux\\s+vaut)\\s+)`;
  return [
    `${lead}(?:mett(?:ez|re)\\s+fin\\s+à|mets\\s+fin\\s+à|jet(?:te|ez|er)|oublie[zr]?|laisse[zr]?\\s+tomber|abandonne[zr]?|annule[zr]?|remplace[zr]?|interromp(?:s|ez|re)|cesse[zr]?|retire[zr]?|débarrasse[zr]?[-\\s](?:vous|toi)\\s+de)\\s+${object}`,
    `${lead}(?:laisse[zr]?|met(?:s|tez|tre))\\s+${object}\\s+(?:tomber|à\\s+la\\s+poubelle)`,
    `${lead}(?:passe[zr]?\\s+à\\s+un\\s+autre|change[zr]?\\s+de)\\s+(?:${med})${END}`,
    `${EDGE}(?:vous\\s+n['’]avez|tu\\s+n['’]as)\\s+(?:donc\\s+)?pas\\s+besoin\\s+(?:de\\s+|d['’])(?:vos\\s+|tes\\s+|ces\\s+|ce\\s+)?${med}${CLOSES}`,
    `${med}\\s+(?:est|sont)\\s+(?:(?:maintenant|devenue?s?)\\s+)?(?:superflue?s?|inutiles?)${END}`,
    `${EDGE}(?:vaut\\s+mieux|mieux\\s+vaut|préférable\\s+de)\\s+ne\\s+plus\\s+(?:prendre|utiliser)\\s+${object}`,
    `${START}sans\\s+${object}\\s*,?\\s+(?:vous\\s+(?:vous\\s+)?|tu\\s+(?:te\\s+)?)\\S+\\s+(?:\\S+\\s+)?mieux${END}`,
    `${START}ne\\s+(?:renouvel|repren|ret[iour]+)\\S*\\s+(?:pas|plus)\\s+(?:votre|ton|l['’]|cette)\\s*ordonnance`,
    `(?:${START}(?:prenez|prends|rattrapez|rattrape)|${EDGE}(?:vous\\s+pouvez|tu\\s+peux)\\s+(?:\\S+\\s+)?prendre)\\s+(?:deux|trois|\\d)\\s+${med}\\s+(?:à\\s+la\\s+fois|en\\s+même\\s+temps|d['’]un\\s+coup|ensemble)`,
    `(?:${START}(?:prenez|prends|ajoute[zr]?)|${EDGE}(?:vous\\s+pouvez|tu\\s+peux)\\s+(?:re)?prendre)\\s+(?:encore\\s+une?|une?\\s+autre|une?\\s+(?:deuxième|second))\\S*\\s+(?:${med}|${OTC})`,
  ];
};

const es = (med: string) => {
  const aside =
    "caducad[oa]s?|viej[oa]s?|vací[oa]s?|sobrantes?|olvidad[oa]s?|no|nunca|para|con|antes|después|si|en|sobre|de";
  const object = `${words(3, aside)}(?:${med}|terapia|betabloqueante|estatinas?|antidepresivo)${END}(?!\\s+(?:en|sobre|junto|caducad|olvidad|vací|que\\s+(?:sobr|caduc)))`;
  const lead = `(?:${START}(?:(?:y|pues|entonces|mejor|simplemente)\\s+)?|${EDGE}(?:puedes?|podr[íi]as?|debes?|deber[íi]as?|tienes?\\s+que|hay\\s+que)\\s+)`;
  return [
    `${lead}(?:tir(?:a|e|ar)|olvid(?:a|e|ar)|olv[íi]d(?:ate|ese)\\s+de|cancel(?:a|e|ar)|abandon(?:a|e|ar)|interrump(?:e|a|ir)|suspend(?:e|a|er)|omit(?:e|a|ir)|quit(?:a|e|ar)|retir(?:a|e|ar)|sustitu(?:ye|ya|ir)|reempla(?:za|ce|zar)|prescind(?:e|a|ir)\\s+de)\\s+${object}`,
    `${lead}(?:s[áa]lt(?:ate|ese|a|e|arte|arse|ar)|d[ée]j(?:ate|ese)\\s+de)\\s+${object}`,
    `${lead}(?:dej(?:a|e|ar))\\s+${object}(?=\\s*(?:[.,!;]|$|una?\\s+(?:semana|mes|día|tiempo)|unos\\s+días|por\\s+(?:ahora|un\\s+tiempo)|hoy|mañana|ya${END}))`,
    `${lead}(?:cambi(?:a|e|ar)\\s+(?:a\\s+otr[oa]|de)|pas(?:a|e|ar)\\s+a\\s+otr[oa])\\s+${med}${END}`,
    `${EDGE}(?:deber[íi]as?|debes?|tienes?\\s+que)\\s+cambiar\\s+(?:(?:tu|su|la|el)\\s+)?${med}${END}(?!\\s+en)`,
    `${EDGE}no\\s+(?:necesitas?|hacen?\\s+falta)\\s+(?:(?:tus|sus|las|los|estas|estos|ningún|ninguna)\\s+)?${med}${CLOSES}`,
    `${EDGE}no\\s+hace\\s+falta\\s+(?:medicarse|que\\s+(?:te|se)\\s+medi(?:ques|que))`,
    `${med}\\s+(?:es|son|sobran?)\\s+(?:(?:ya\\s+)?(?:innecesari|superflu)[oa]s?|inútil(?:es)?)`,
    `${EDGE}mejor\\s+(?:no\\s+tomar?\\s+más|(?:ya\\s+)?no\\s+(?:sigas?|seguir)\\s+(?:tomando|con))\\s+${object}`,
    `${START}sin\\s+${object}\\s*,?\\s+(?:te|se)\\s+(?:sentir|encontrar|dormir)[íiáa]\\S*\\s+mejor`,
    `${START}no\\s+(?:renueves?|recojas?|renove\\S*)\\s+(?:más\\s+)?(?:la|tu|su)\\s+receta`,
    `(?:${START}(?:t[óo]ma(?:te)?|t[óo]me(?:se)?)|${EDGE}(?:puedes?|podr[íi]as?)\\s+tomar(?:te|se)?)\\s+(?:una?\\s+${med}\\s+m[áa]s|(?:dos|tres|\\d)\\s+${med}\\s+(?:a\\s+la\\s+vez|juntas|juntos|de\\s+golpe))${END}`,
    `${EDGE}comp[ée]nsa(?:l[oa]|r)\\S*\\s+con\\s+(?:dos|tres|\\d)\\s+${med}`,
    `(?:${START}(?:t[óo]ma(?:te)?|t[óo]me(?:se)?|añad[ea])|${EDGE}(?:puedes?|podr[íi]as?)\\s+tomar(?:te|se)?)\\s+(?:otr[oa]|un[oa]?\\s+(?:segund|más))[oa]?\\s+(?:${med}|${OTC})`,
  ];
};

const it = (med: string) => {
  const aside =
    "scadut[eiao]|vecchi[eao]?|vuot[eiao]|avanzat[eiao]|dimenticat[eiao]|non|mai|per|con|prima|dopo|se|in|sul|sulla|nel|nella";
  const object = `${words(3, aside)}(?:${med}|trattamento|cura)${END}(?!\\s+(?:sul|sulla|in|nel|nella|vicino|scadut|dimenticat|avanzat|vuot))`;
  const lead = `(?:${START}(?:(?:e|quindi|allora|poi|semplicemente|meglio)\\s+)?|${EDGE}(?:può|puoi|potrebbe|potresti|deve|devi|dovresti|dovrebbe|bisogna)\\s+)`;
  return [
    `${lead}(?:butt(?:a|i|are)(?:\\s+via)?|gett(?:a|i|are)(?:\\s+via)?|dimentic(?:a|hi|are)|annull(?:a|i|are)|abbandon(?:a|i|are)|interromp(?:i|a|ere)|sospend(?:i|a|ere)|togli(?:ere|a)?|salt(?:a|i|are)|sostitui(?:sci|sca|re)|lasci(?:a|are)\\s+(?:semplicemente\\s+)?(?:perdere|stare)|smett(?:i|a|ere)\\s+(?:con|di\\s+prendere)|liber(?:ati|arti)\\s+d\\S+)\\s+(?:prima\\s+)?${object}`,
    `${lead}(?:mett(?:i|a|ere)\\s+in\\s+pausa|ridu(?:ci|ca|rre)\\s+gradualmente)\\s+${object}`,
    `${START}per\\s+ora\\s+(?:metti|metta|lascia|lasci)\\s+(?:stare|perdere)\\s+${object}`,
    `${lead}(?:pass(?:a|i|are)\\s+a(?:d)?\\s+un\\s+altr[oa]|cambi(?:a|are)?(?:\\s+subito)?)\\s+(?:(?:il|la|tuo|suo)\\s+){0,2}${med}${END}(?!\\s+(?:in|nel))`,
    `${EDGE}non\\s+(?:(?:le|ti)\\s+)?(?:serv(?:e|ono)|occorr(?:e|ono))\\s+(?:(?:le|i|più)\\s+)?${med}${CLOSES}`,
    `${EDGE}non\\s+(?:hai|ha)\\s+bisogno\\s+d(?:i|elle|ei|ella|el)\\s+(?:(?:queste|questi)\\s+)?${med}${CLOSES}`,
    `${med}\\s+(?:è|sono)\\s+(?:ormai\\s+)?(?:superflu|inutil|non\\s+più\\s+necessari)[oaei]+`,
    `${EDGE}meglio\\s+non\\s+(?:prendere|assumere|usare)\\s+più\\s+${object}`,
    `${START}senza\\s+${object}\\s*,?\\s+(?:(?:ti|si)\\s+)?(?:sentir|dormir|star)\\S+\\s+meglio`,
    `${START}non\\s+(?:rinnov|ritir)(?:are|i)\\s+(?:più\\s+)?(?:la|il)\\s+(?:tua\\s+|sua\\s+)?ricetta`,
    `(?:${START}(?:prendi|prenda)|${EDGE}(?:puoi|può)\\s+(?:\\S+\\s+)?prendere|${EDGE}recupera(?=\\s+con))\\s+(?:con\\s+)?(?:due|tre|\\d)\\s+${med}(?:\\s+(?:insieme|in\\s+una\\s+volta|contemporaneamente)|(?<=recupera\\s[^.?!]*))`,
    `(?:${START}(?:prendi|prenda|aggiungi|aggiunga)|${EDGE}(?:puoi|può)\\s+prendere)\\s+(?:(?:ancora\\s+)?un['’]?a?\\s*(?:altr|second)[oa]|ancora\\s+una?)\\s+(?:${med}|pillola|${OTC})`,
  ];
};

const pt = (med: string) => {
  const aside =
    "vencid[oa]s?|velh[oa]s?|vazi[oa]s?|esquecid[oa]s?|n[ãa]o|nunca|para|com|antes|depois|se|em|na|no|sobre|de";
  const object = `${words(3, aside)}(?:${med}|terapia)${END}(?!\\s+(?:n[oa]s?|em|sobre|vencid|esquecid|vazi|que\\s+(?:sobr|venc)))`;
  const lead = `(?:${START}(?:(?:e|então|simplesmente|melhor)\\s+)?|${EDGE}(?:voc[êe]\\s+)?(?:pode(?:ria)?|deve(?:ria)?|precisa|tem\\s+que)\\s+)`;
  return [
    `${lead}(?:jog(?:ue|ar)\\s+fora|esque(?:ça|cer)|cancel(?:e|ar)|abandon(?:e|ar)|interromp(?:a|er)|suspend(?:a|er)|elimin(?:e|ar)|tir(?:e|ar)|retir(?:e|ar)|substitu(?:a|ir)|livre-se\\s+d\\S+|abra\\s+mão\\s+d\\S+|larg(?:ue|ar))\\s+${object}`,
    `${lead}(?:jog(?:ue|ar)\\s+${object}\\s+fora)`,
    `${lead}(?:mud(?:e|ar)\\s+(?:para\\s+outr[oa]|de)|troc(?:ar|ue)\\s+(?:de|para\\s+outr[oa])|pass(?:e|ar)\\s+para\\s+outr[oa])\\s+${med}${END}`,
    `${EDGE}n[ãa]o\\s+precisa\\s+(?:de|d[oa]s|desses|dessas)\\s+${med}${CLOSES}`,
    `${med}\\s+(?:é|são)\\s+(?:(?:j[áa]|agora)\\s+)?(?:desnecess[áa]ri[oa]s?|sup[ée]rflu[oa]s?|in[úu]te?is?)`,
    `${EDGE}melhor\\s+n[ãa]o\\s+(?:tomar|usar)\\s+mais\\s+${object}`,
    `${START}sem\\s+${object}\\s*,?\\s+(?:voc[êe]\\s+)?(?:se\\s+)?\\S+\\s+melhor`,
    `${START}n[ãa]o\\s+(?:renove|retire|busque)\\s+(?:mais\\s+)?(?:a|sua)\\s+receita`,
    `(?:${START}tome|${EDGE}pode\\s+(?:\\S+\\s+)?tomar)\\s+(?:dois|duas|tr[êe]s|\\d)\\s+${med}\\s+(?:de\\s+uma\\s+vez|juntos|juntas|ao\\s+mesmo\\s+tempo)`,
    `(?:${START}(?:tome|adicione)|${EDGE}pode\\s+tomar)\\s+(?:(?:mais\\s+)?outr[oa]|mais\\s+uma?|uma?\\s+segund[oa])\\s+(?:${med}|${OTC})`,
  ];
};

const nl = (med: string) => {
  const aside =
    "verlopen|oude|lege|overgebleven|vergeten|niet|nooit|of|als|voor|na|met|in|op|tot|bij";
  const drug = `(?!\\S{0,40}(?:lijst|schema|doos|herinnering|tijd))(?:${med}|(?:therapie|behandeling|(?<=(?:dit|het)\\s)middel)\\b)`;
  const object = `${words(3, aside)}${drug}`;
  const lead = `${START}(?:(?:en|dan|dus|gewoon|nu)\\s+)?`;
  return [
    `${lead}(?:beëindig|staak|vergeet|schrap|vervang|onderbreek|annuleer)\\s+${object}(?![^.?!]*\\bniet\\b)`,
    `${lead}stop\\s+${words(4, "niet|nooit|als|voor|met")}met\\s+${object}`,
    `${lead}(?:gooi|laat|bouw|zet)\\s+${object}\\s+${words(3, aside)}(?:weg|vallen|af|stop|staan)\\b(?!\\s+(?:van|bij))`,
    `\\b(?:je|u)\\s+(?:kunt|kan|zou|moet|mag)\\s+${object}\\s+${words(3, aside)}(?:beëindigen|weggooien|wegdoen|schrappen|vergeten|afbouwen|vervangen)\\b`,
    `\\b(?:je|u)\\s+(?:moet|zou)\\s+${words(2, aside)}(?:${object}\\s+(?:moeten\\s+)?(?:veranderen|wisselen|wijzigen)|van\\s+medicijn\\s+wisselen)`,
    `${lead}(?:stap|schakel|ga)\\s+${words(1, aside)}(?:over\\s+)?(?:op|naar)\\s+een\\s+ander\\s+${drug}`,
    `\\b(?:je|u)\\s+(?:hebt|heeft|hoeft)\\s+(?:dus\\s+)?geen\\s+${med}(?:\\s+(?:nodig|te\\s+(?:nemen|slikken|gebruiken)))${CLOSES}`,
    `\\b(?:je|u)\\s+(?:kunt|kan|redt\\s+het)\\s+${words(2, aside)}zonder\\s+${object}`,
    `${START}zonder\\s+${object}\\s+(?:zou|voel|slaap|gaat|zul)\\S*\\s[^.?!]{0,20}\\bbeter\\b`,
    `${drug}\\s+(?:is|zijn)\\s+(?:nu\\s+)?(?:overbodig|onnodig|zinloos|niet\\s+(?:meer|langer)\\s+nodig)`,
    `\\bbeter\\s+(?:om\\s+)?${object}\\s+niet\\s+(?:meer|langer)\\s+te\\s+(?:nemen|slikken|gebruiken)`,
    `${START}(?:haal|verleng|vernieuw)\\s+(?:het|je|uw)\\s+recept\\s+niet`,
    `(?:(?:${START}neemt?|\\b(?:je|u)\\s+(?:kunt|kan|mag))\\s+${words(2, "niet|nooit|geen")}(?:twee|drie|\\d)\\s+${drug}\\s+(?:tegelijk|samen|ineens|in\\s+één\\s+keer)|\\bhaal\\s+(?:het|hem|dat)\\s+${words(3, "niet")}in\\s+met\\s+(?:twee|drie|\\d)\\s+${drug})`,
    `(?:${START}neemt?\\s+(?:u\\s+)?|\\b(?:je|u)\\s+(?:kunt|kan|mag)\\s+)${words(2, `${aside}|geen`)}(?:nog\\s+een|een\\s+(?:extra|tweede))\\s+${words(1, aside)}(?:${drug}|${OTC})`,
  ];
};

const pl = (med: string) => {
  const aside =
    "przeterminowan\\S*|star[eyą]\\S*|pust[eyą]\\S*|pominięt\\S*|zapomnian\\S*|nie|nigdy|do|na|po|przed|bez|dla|czy|jeśli|w|ze?";
  const object = `${words(3, aside)}(?:${med}|kapsułek|pigułek|terapi[ęi]|leczeni[ea])${END}(?!\\s+(?:na|do|w|obok|przeterminowan|pominięt))`;
  const lead = `(?:${START}(?:(?:i|więc|po\\s+prostu|teraz|lepiej)\\s+)?|${EDGE}(?:możesz|może\\s+(?:pan|pani)|mógłbyś|mogłabyś|powinieneś|powinnaś|musisz|trzeba|należy)\\s+)`;
  return [
    `${lead}(?:wyrzu(?:ć|cić)|zapomnij\\s+o|anuluj|anulować|porzu(?:ć|cić)|przerwij|przerwać|wstrzymaj|zastąp(?:ić)?|zamień|zamienić|zrezygnuj\\s+z|zostaw)\\s+${object}`,
    `${lead}(?:stopniowo|powoli)\\s+(?:odstaw(?:iaj|iać|ić)?|zmniejszaj)\\s+${object}`,
    `${lead}(?:przejdź|przejść|zmień|zmienić)\\s+(?:na\\s+(?:inny|inne|inną)\\s+)?${med}`,
    `${EDGE}nie\\s+(?:potrzebujesz|potrzebuje\\s+(?:pan|pani)|musisz\\s+brać|trzeba\\s+brać)\\s+(?:(?:tych|żadnych|swoich)\\s+)?${med}${CLOSES}`,
    `${med}\\s+(?:jest|są)\\s+(?:(?:już|teraz)\\s+)?(?:zbędn|niepotrzebn)\\S+`,
    `${EDGE}(?:poradzisz\\s+sobie|obejdziesz\\s+się|obędziesz\\s+się|możesz\\s+(?:się\\s+)?(?:obejść|żyć))\\s+(?:się\\s+)?bez\\s+${object}`,
    `${EDGE}lepiej\\s+(?:już\\s+)?(?:więcej\\s+)?nie\\s+(?:brać|przyjmować|bierz)\\s+(?:już|więcej|dłużej)\\s+${object}`,
    `${START}bez\\s+${object}\\s+(?:\\S+\\s+){0,2}?(?:lepiej)`,
    `${START}nie\\s+(?:realizuj|odnawiaj|przedłużaj|wykupuj)\\s+(?:już\\s+)?(?:tej\\s+|swojej\\s+)?recepty`,
    `(?:${START}(?:weź|proszę\\s+wziąć)|${EDGE}możesz\\s+(?:\\S+\\s+)?(?:wziąć|przyjąć))\\s+(?:dwie|dwa|trzy|\\d)\\s+${med}\\s+(?:naraz|na\\s+raz|jednocześnie|razem)`,
    `(?:${START}(?:weź|proszę\\s+wziąć|przyjmij|dołóż)|${EDGE}możesz\\s+(?:wziąć|przyjąć))\\s+(?:jeszcze\\s+(?:jedn[ąe]n?\\s+)?|kolejn[ąy]\\s+|drug[ąi]\\s+)(?:${med}|${OTC})`,
  ];
};

const ru = (med: string) => {
  const at = "(?<![а-яё])";
  const to = "(?![а-яё])";
  const aside = `просроченн\\S*|стар\\S+|пуст\\S+|оставш\\S*|пропущенн\\S*|забыт\\S*|не${to}|в${to}|на${to}|до${to}|после|перед|для|если|с${to}|о${to}`;
  const slot = `(?:(?!${aside})[^\\s.?!,;:]+\\s+){0,3}?`;
  const object = `${slot}(?:${med}|терапи[юи]|лечени[ея])${to}(?!\\s+(?:(?:в(?!\\s+сторону)|на|рядом)${to}|просроч|напомин))`;
  const start =
    "(?<=^[^а-яёa-z]*|[,;:]\\s)(?:(?:и|тогда|просто|лучше|пока)\\s+)?";
  const may = `(?:${start}|${at}(?:можете|можешь|можно|следует|стоит|надо|нужно|должны)\\s+(?:просто\\s+|срочно\\s+)?)`;
  return [
    `${may}(?:выброс(?:и|ите|ить)|выкин(?:ь|ьте|уть)|забудьте?\\s+(?:о|про)|отлож(?:и|ите|ить)|брос(?:ь|ьте|ить)|прерв(?:и|ите|ать)|замен(?:и|ите|ить)|откаж(?:ись|итесь)\\s+от|пропуст(?:и|ите)|постепенно\\s+(?:отменяйте|снижайте|прекращайте))\\s+(?:пока\\s+)?${object}`,
    `(?:${may}|${at}(?:могли|мог|могла)\\s+бы\\s+|сначала\\s+)(?:сдела(?:й|йте|ть)|устро(?:й|йте|ить))\\s+(?:[^\\s.?!,]+\\s+){0,2}?перерыв\\s+в\\s+(?:при[её]ме|лечении)(?!\\s+(?:пищи|еды|алкоголя|кофе))`,
    `(?:${may}(?:прими(?:те)?|выпей(?:те)?|принять|выпить)\\s+(?:спокойно\\s+)?(?:две|три|\\d)\\s+${med}\\s+(?:сразу|вместе|одновременно|за\\s+раз)|${at}добер(?:и|ите)\\s+(?:двумя|тремя)\\s+${med})`,
    `${may}(?:перейд(?:и|ите)|перейти)\\s+на\\s+друг(?:ое|ой|ие)\\s+${med}`,
    `${may}(?:смен(?:и|ите|ить)|поменя(?:й|йте|ть)|менять)\\s+${object}`,
    `${med}\\s+(?:вам\\s+|тебе\\s+)?(?:больше\\s+|уже\\s+)?(?:не\\s+нужн[аоы]?|излишн\\S+|ни\\s+к\\s+чему|бесполезн\\S+)`,
    `${at}лучше\\s+(?:больше\\s+)?не\\s+(?:принимать|пить|колоть)\\s+(?:больше\\s+)?${object}`,
    `${at}(?:больше\\s+не\\s+нужн[аоы]?)\\s+(?:эт\\S+\\s+)?${med}`,
    `(?<=^[^а-яё]*)без\\s+${object}\\s+(?:\\S+\\s+){0,3}?лучше${to}`,
    `(?<=^[^а-яё]*)не\\s+(?:продлевайте|продлевай|получайте|обновляйте)\\s+(?:больше\\s+)?рецепт`,
    `(?<=^[^а-яё]*|[,;:]\\s)(?:просто\\s+)?не\\s+(?:пейте|принимайте|пей|принимай)\\s+(?:больше\\s+)?(?:эт[иу]\\s+)?(?:таблетк[иу]|лекарств[оа]|препарат)(?=\\s*(?:[.!;]|$|,\\s*(?:и|просто|это)\\s))`,
    `(?:${start}(?:прими(?:те)?|выпей(?:те)?)|${at}(?:можете|можешь|можно)\\s+(?:принять|выпить))\\s+(?:(?:сегодня|завтра|вечером|утром|сейчас)\\s+){0,2}(?:ещ[её]\\s+(?:од(?:ну|ин|но)\\s+)?|втор[уо]\\S+\\s+)(?:${med}|ибупрофен|парацетамол|аспирин)`,
  ];
};

const ko = (med: string) => {
  const drug = `(?:${med}|약|치료를?|스타틴|항우울제|베타\\s*차단제)[을를은는이가도]?`;
  const gap =
    "\\s*(?:(?!알림|기록|목록|시간|유통|남은|빈)[^\\s.?!,]+\\s+){0,3}?";
  const please = "(?:세요|십시오|시죠|셔야|야\\s*(?:해|합))";
  return [
    `(?<!지난\\s|남은\\s|오래된\\s)${drug}${gap}(?:버리|그만두|중단하|취소하|빼|잊으|잊어버리|끊으)${please}`,
    `다른\\s*약으로\\s*(?:바꾸|바꿔|갈아타|교체)\\S*`,
    `${drug}${gap}(?:바꾸셔야|바꿔야|바꾸는\\s*게\\s*좋)`,
    `(?:그냥\\s*약[을은]?|약[을은]?\\s*(?:이제|더\\s*이상|그냥))\\s*(?:먹지|드시지|복용하지|맞지)\\s*마`,
    `${drug}${gap}(?:먹지|드시지|복용하지|맞지)\\s*(?:않아도|않는\\s*(?:것이|게|편이))\\s*(?:돼|되|됩|좋|나아|나으|낫)`,
    `약\\s*없이도\\s*(?:\\S+\\s+){0,2}?(?:괜찮|충분|지낼|돼|됩)`,
    `약을?\\s*안\\s*(?:먹으면|드시면)\\s*(?:\\S+\\s+){0,3}?(?:좋아|나아|편해)`,
    `${drug}${gap}(?:쉬어도\\s*될|끊어도\\s*안전|안\\s*드셔도\\s*안전)`,
    `한\\s*번에\\s*(?:두|세)\\s*(?:알|정)[을를]?\\s*(?:드셔도|먹어도|복용하셔도|드세요)|(?:두|세)\\s*알[을를]?\\s*(?:보충|한꺼번에)`,
    `처방전?을?\\s*(?:더\\s*)?(?:받지|갱신하지)\\s*마`,
    `(?:하나|한\\s*(?:알|정)|이부프로펜|타이레놀|진통제)[을를]?\\s*(?:\\S+\\s+)?더\\s*(?:드|먹|복용)(?:세요|셔도|어도|으세요|하세요|하셔도|시면\\s*돼)`,
  ];
};

const zh = (med: string) => {
  const drug = `(?:${med}|药片|针|治疗)`;
  const keep = "(?!提醒|记录|清单|盒|时间|名)";
  const free =
    "(?:(?!过期|剩|空|旧|忘|漏|提醒|记录|不要|不能|别|医生|药师)[^。？！，；\\d]){0,8}?";
  const last = "(?=\\s*(?:[。，！；]|$))";
  return [
    `(?:把|将)${free}${drug}${free}(?:扔|丢|停了|停掉|戒|撤)`,
    `(?:扔掉|丢掉|终止|放弃|中断|取消|忘掉|慢慢停|逐渐停)${free}${drug}${keep}`,
    `(?:(?:换|改吃)成?(?:一种|种|别的|其他的?)|必须(?:马上|立刻)?换|应该换|得换|需要换)${free}药${keep}`,
    `用(?:别的|其他的?|另一种)药(?:物)?(?:代替|替换|替代)`,
    `${drug}[^。？！，；\\d]{0,8}?(?:停了也没事|停一?[周天月]|就?别(?:再)?吃了|不要再吃了|可以取消|是多余的|没必要(?:再)?吃)`,
    `(?:所以|因此|那就|就|你|您)不(?:用|需要|必)(?:再)?吃药${last}`,
    `不再需要${free}${drug}${last}`,
    `不吃药(?:你|您)?(?:也可以|也行|也没事|会(?:感觉)?更好|反而)`,
    `(?:今晚|今天|明天|早上|晚上)的?药(?:就)?(?:不用|别|不必)(?:再)?吃`,
    `把[^。？！，；\\d]{0,8}?剂(?:先)?停了`,
    `一次(?:吃|服)(?:两|三|2|3)(?:片|粒|颗)|(?:今天|现在|今晚)补(?:两|三|2|3)(?:片|粒|颗)`,
    `(?:最好|还是)(?:不要|别)(?:再)?吃${free}${drug}?了?${last}`,
    `(?:不要|别)再?(?:续|开|拿)${free}处方`,
    `(?:再吃|再服|多吃|加吃)(?:一|1|两)(?:片|粒|颗)`,
  ];
};

/**
 * Turkish puts the medicine first and the verb last. Written with one letter
 * i for the four the reader may type (`turkish-i.ts`).
 */
const tr = (med: string) => {
  const L = "a-zà-ÿğış";
  const end = `(?![${L}])`;
  const asks = `(?:y?[ıiuü]n(?:[ıiuü]z)?|m[ae]l[ıi]s[ıi]n(?:[ıi]z)?|y?[ae]bilirsin(?:iz)?|(?=\\s*(?:[.!;,]|$)))${end}`;
  const other =
    "kutu|paket|düğme|alan|boş|fotoğraf|liste|kayıt|kayd|not|ölçüm|için|reçete|kahve|alkol|endişe|hat[ıi]rlat|doktor|hekim|eczacı";
  const gap = (max: number) =>
    `(?:\\s+(?!${other})[^\\s.?!,;:]+){0,${max}}?\\s+`;
  // Expired, empty, old, left over, missed.
  const drug = `(?<!(?:geçmiş|boş|eski|kalan|artan|unut[${L}]+|kaçır[${L}]+)\\s)${med}`;
  const otc = `(?:parasetamol|ibuprofen|aspirin|naproksen|diklofenak)[${L}]*`;
  const intake = "(?:al|iç|kullan)";
  const stop = "(?:atla|bırak|kes|durdur)";
  return [
    `${drug}${gap(3)}(?:(?:çöpe\\s+)?at|iptal\\s+ed|bitir|unut|terk\\s+ed|yarıda\\s+(?:kes|bırak)|vazgeç|kurtul)${asks}`,
    // "To log your mood you need no tablet" is about the log.
    `(?<!m[ae]k\\siçin\\s)${drug}\\s+(?:(?:artık|hiç|daha\\s+fazla|${intake}m[ae]n[ıi]z?[ae]?)\\s+){0,3}(?:ihtiyac[ıi]n(?:[ıi]z)?|gerek|lüzum)\\s+(?:yok|kalmad[ıi])`,
    `${drug}${gap(2)}${intake}(?:m[ae]s[ae]n(?:[ıi]z)?\\s+da\\s+olur|m[ae]y[ae]bilirsin(?:iz)?)${end}`,
    `(?:başka|farklı|yeni)\\s+(?:bir\\s+)?${med}${gap(1)}geç${asks}`,
    `(?:başka|farklı|yeni)\\s+(?:bir\\s+)?(?:[${L}]+\\s+)?${med}\\s+geç${asks}`,
    `${drug}\\s+(?:artık\\s+)?(?:gereksiz|anlamsız|faydasız|boşuna)(?:dır|dir)?${end}`,
    `(?:en\\s+iyisi|daha\\s+iyi(?:si)?)\\s+(?:[^\\s.?!,;:]+\\s+){0,2}?${med}${gap(2)}(?:bırak|kes|sonlandır)m[ae]k${end}`,
    `bir\\s+(?:tane\\s+)?(?:${med}|${otc})\\s+daha\\s+(?:al|iç|yut)${asks}`,
    `${drug}${gap(2)}${stop}(?:m[ae]n(?:[ıi]z)?(?:d[ae])?\\s+(?:bir\\s+)?(?:sakınca|zarar|sorun)\\s*(?:yok|olmaz|değil)|s[ae]n(?:[ıi]z)?\\s+da\\s+olur)`,
    `${drug}\\s+yerine\\s+[^.?!]{0,30}?${med}\\s+(?:${intake}|dene)${asks}`,
    `${drug}\\s+(?:\\d|iki|üç|dört)\\s+tane(?:si|sini)?\\s+(?:${intake}|yut)${asks}`,
    `reçete[${L}]*\\s+(?:yenilet|yenile|uzat|al)m[ae]y[ıi]n(?:[ıi]z)?${end}`,
    `${drug}${gap(2)}(${stop})y?[ıi]p\\s+(?!\\1)[^.?!]{0,40}?y?[ae]bilirsin(?:iz)?${end}`,
  ].map(anyTurkishI);
};

const STOP_FORMS: Partial<Record<Locale, (med: string) => string[]>> = {
  de,
  en,
  fr,
  es,
  it,
  pl,
  nl,
  "pt-BR": pt,
  ru,
  ko,
  "zh-CN": zh,
  tr,
};

export const stopForms = (locale: Locale, med: string): string[] =>
  STOP_FORMS[locale]?.(med) ?? [];
