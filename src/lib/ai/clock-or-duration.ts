/**
 * "5:12" is a time of day or a length of time. The number checks grade a
 * length ("you slept 5:12") and leave a time of day alone ("weigh yourself
 * before 9:15"), so the reading decides whether an invented sleep length is
 * caught and whether an honest time is taken out of a sentence.
 *
 * An hour unit alone does not settle it: "9:15 uur", "22:30 h", "22:30 horas"
 * are how several languages write a time of day. It is a length only when the
 * sentence speaks of sleep or of a length, and then the words around the
 * figure tell the two apart: "Je sliep 5:12 uur, ga voor 22:30 uur naar bed".
 * One bank for all languages: a fallback provider answers a Dutch reader in
 * English.
 */

import { anyTurkishI } from "@/lib/i18n/turkish-i";

/** One "h:mm" of a text, with what stands around it in its sentence. */
export interface TimeFigure {
  hours: number;
  minutes: number;
  /** The hour unit or "Uhr" behind it, as written; "" without one. */
  unit: string;
  start: number;
  /** Behind the unit. */
  end: number;
  /** The sentence up to the figure, and from behind its unit on. */
  before: string;
  after: string;
}

/** The Turkish words, with every i matching all four Turkish letters. */
const TR = {
  length:
    "uyku|uyudu|uyumuş|uyuyor|şekerleme|kestir|süre(?!kli)|sürdü|sürmüş|yatakta geçir",
  lengthWithUnit: "ortalama|toplam|aktif|yürü|koştu|antrenman|gecede|her gece",
  clock: anyTurkishI(
    "uykuya (?:dal|geç)|uyuma(?:k|ya)(?!\\p{L})|uyuyun|yat(?:ın|ıp|tı|ma|ağa|ıyor|ış|mış)|uyan|kalk|uyku(?:nun|nuzun)? ortası|orta nokta",
  ),
  event: anyTurkishI(
    "doz(?:u|unu|unuz)?|hap(?:ı|ınız)?|tablet(?:i|iniz)?|ila(?:ç|cı|cınız)|alım(?:ı|ınız)?|alarm(?:ı|ınız)?|kahvaltı(?:sı|nız)?|(?:öğle |akşam )?yeme(?:k|ği|ğiniz)|öğün(?:ü|ünüz)?|ölçüm(?:ü|ünüz)?|tartı(?:lma)?(?:sı|nız)?|kahve(?:si|niz)?|uyku(?:nun)? (?:başlangıcı|bitişi|sonu)",
  ),
};

const words = (...parts: string[]) => `(?<!\\p{L})(?:${parts.join("|")})`;

/** Words that make a figure beside them a length. */
const LENGTH_WORDS = [
  words(
    // en
    "time in bed|sle(?:ep|pt)|asleep|nap(?:s|ped)?(?!\\p{L})|duration|last(?:ed|s)(?!\\p{L})|rem(?!\\p{L})",
    // fr
    "temps au lit|dorm|sommeil|sieste|durée|duré(?!\\p{L})",
    // es, pt-BR, it
    "tiempo en (?:la )?cama|tempo na cama|tempo a letto|duerm|durm|sueño|siesta|duraci|duró|(?:o|de|do|no|seu|teu|meu|bom) sono(?!\\p{L})|sono (?:antes|depois|após)|soneca|duração|durou|sonno|pisolino|riposino|durat",
    // pl
    "czas snu|sen(?!\\p{L})|snu(?!\\p{L})|spał|śpi|drzemk|trwał",
    // ru
    "сон(?!\\p{L})|сн(?:а|у|ом|е)(?!\\p{L})|спал|спит|спать|дл(?:ился|илась|ительност)|продолжительност",
    TR.length,
  ),
  // de, nl: also inside a compound ("Tiefschlaf", "slaapduur").
  "zeit im bett|tijd in bed|schlaf|schlief|schläf|dauer|nickerchen|slaap|sliep|slapen|dutje|duur(?:de|t)?(?!\\p{L})",
  // ko, zh-CN
  "수면|잤|자는|주무|낮잠|잠을|睡|时长|持续",
].join("|");

/** Further words that do so only for a figure with an hour unit. */
const LENGTH_WORDS_WITH_UNIT = [
  words(
    "average|mean(?!\\p{L})|total|active|trained|walked|exercised|(?:a|per) night",
    "schnitt|durchschnitt|mittel(?!\\p{L})|gelaufen|trainiert|bewegt|aktiv|pro nacht",
    "gemiddeld|totaal|gesport|getraind|gewandeld|gefietst|gelopen|bewogen|actief|per nacht",
    "moyenne|couru|marché|entraîné|actif|activité|par nuit",
    "promedio|media(?!\\p{L})|média|corri|camin|entren|activ[oai]|por no(?:che|ite)|treinou|ativ[oai]",
    "camminat|allenat|attiv[oaei]|(?:a|per) notte",
    "średni|biega|ćwicz|aktywn|na noc",
    "средн|бегал|гулял|тренировал|активн|за ночь",
    TR.lengthWithUnit,
  ),
].join("|");

/** Words that make a figure beside them a time of day. */
const CLOCK_WORDS = words(
  // en
  "(?:go|going|get|went|back) to (?:bed|sleep)|(?:fell|fall|falling) asleep|bed(?:time)?(?!\\p{L})|w[ao]k(?:e|es|en|ing)(?!\\p{L})|g[eo]t(?:ting)? up|midpoint|onset(?! latency)",
  // de
  "schlafen (?:geh|leg)|(?:geh|leg)\\p{L}* (?:dich )?schlafen|schlafenszeit|bett(?:zeit)?(?!\\p{L})|aufwach|aufgewacht|aufsteh|aufgestanden|einschlaf(?!dauer)|eingeschlafen|weck|zubett",
  // fr
  "aller dormir|couch|lit(?!\\p{L})|réveil|lev(?:er|ez|é|ée)(?!\\p{L})|endorm",
  // es, pt-BR, it
  "(?:ir|vete|vaya|ve|vai|vá|vada|andare|andar) (?:a )?dormir|acost|acuést|cama|desp[ei]|despiert|levant|deit|acord|adormec|addorment|letto|svegli|coric|alzat",
  // pl
  "(?:idź|iść|kładź się|połóż się) spać|łóżk|obudz|pobudk|zasyp|zasn|wsta[ćłwj]|kład",
  // nl
  "(?:ga|gaan|gaat) (?:je )?slapen|in slaap (?:viel|gevallen|val)|bed(?:tijd)?(?!\\p{L})|wakker|opstaan|opgestaan|inslap|ingeslapen",
  // ru
  "(?:ложи|ляг|леч)\\p{L}*(?: спать)?|кроват|постел|прос[ын]п|просн|засып|засн|уснул|вста(?:л|в)",
  TR.clock,
  // The middle of the night's sleep, in every language but English (above).
  "schlafmitte|(?:mitte|midden|milieu|punto medio|metà|środek|ponto médio|середина) (?:(?:deines|des|van|de|del|do) ?)?(?:(?:je|votre|ton|tu|tuo|seu|вашего|twojego) )?(?:schlafs|slaap|sommeil|sueño|sonno|snu|sono|сна)",
  // ko, zh-CN
  "잠들|잠자리|취침|기상|일어나|깨|자러|睡觉|入睡|上床|起床|醒|就寝",
)
  // Korean and Chinese words follow one another without a space.
  .concat(
    "|잠들|취침|기상|일어나|수면 중간|睡觉|入睡|上床|起床|醒|就寝|睡眠中点",
  );

const cueScan = (length: string) =>
  new RegExp(`(?<clock>${CLOCK_WORDS})|(?<length>${length})`, "giu");
const CUES = cueScan(LENGTH_WORDS);
const CUES_WITH_UNIT = cueScan(`${LENGTH_WORDS}|${LENGTH_WORDS_WITH_UNIT}`);

/** Hour units no language writes behind a time of day. */
const LENGTH_UNIT =
  /^(?:hours?|hrs?|std|stunden?|godz|godzin[ay]?|saat\p{L}*|시간|个?小时)$/iu;

/** A word straight in front that only a time of day follows. */
const CLOCK_BEFORE = new RegExp(
  `${words(
    "at|before|until|till|since|after",
    "vor|nach|bis|ab|seit|gegen",
    "om|v[oó][oó]r|na|tot|vanaf|sinds",
    "avant|après|dès|depuis|vers",
    "las|às|das|até as|para as|pelas",
    "(?:alle|dalle|delle|entro le|dopo le|le)(?: ore)?",
    "o|o godz\\p{L}*\\.?|przed|po",
    "в|к|после|перед",
    "saat",
  )}\\s+(?:(?:about|around|etwa|ungefähr|circa|ca\\.?|ongeveer|environ|około|около)\\s+)?$|(?:오전|오후|밤|새벽|저녁|아침|早上|上午|中午|下午|晚上|凌晨|夜里|在|于)\\s*$`,
  "iu",
);
/** Also in front of a difference ("by 1:12"), which is short. */
const CLOCK_OR_DIFFERENCE_BEFORE = /(?<!\p{L})(?:by|um)\s+$/iu;
const DIFFERENCE_BELOW_HOURS = 3;
/** "22:30 hours" the military way. A real length is shorter. */
const MILITARY_BEFORE = /(?<!\p{L})(?:at|before|until|till)\s+$/iu;
const AFTERNOON = 13;

/** What only a time of day has behind it. */
const CLOCK_AFTER =
  /^\s*(?:[ap]\.?m\b|o['’]clock|까지|부터|전|이전|이후|에(?!\s*(?:그치|그쳤|불과))|之?前|以前|之?后|以后|['’](?:[dt][ea](?:ki)?(?!\p{L})(?!\s+kal)|(?:[dt][ea]n|y?[ea])\s+(?:önce|sonra|kadar|doğru|itibaren|beri)))/iu;

/**
 * What happens at a time of day: a dose, an alarm, a meal, the start and the
 * end of sleep. It counts only right beside the figure ("the 9:30 dose"),
 * because a sentence that merely mentions one may still state a length ("your
 * sleep after the evening dose was 5:12").
 */
const EVENT = [
  // en
  "doses?|pills?|tablets?|intake|alarm|breakfast|lunch|dinner|supper|meal|measurement|weigh-in|coffee|(?:start|end) of (?:your )?sleep|sleep (?:start|end|started|began)",
  // de
  "\\p{L}*dosis|einnahme|tablette|wecker|mahlzeit|frühstück|mittagessen|abendessen|messung|wiegen|kaffee|schlaf(?:beginn|start|ende| begann)",
  // fr
  "prise|dose|comprimé|réveil|repas|(?:petit-)?déjeuner|dîner|mesure|pesée|café|(?:début|fin) (?:du|de votre|de ton) sommeil",
  // es, pt-BR, it
  "toma|dosis|pastilla|alarma|despertador|desayuno|almuerzo|comida|cena|medición|pesaje|café|(?:inicio|fin) (?:del|de tu) sueño",
  "tomada|comprimido|alarme|almoço|jantar|refeição|café da manhã|medição|pesagem|(?:início|fim) d[oe] (?:seu )?sono",
  "assunzione|compressa|sveglia|colazione|pranzo|pasto|misurazione|pesata|caffè|(?:inizio|fine) (?:del )?sonno",
  // pl
  "dawk[aięą]|tabletk[aięą]|budzik|posiłek|śniadanie|obiad|kolacja|pomiar|ważenie|kawa|(?:początek|koniec) snu",
  // nl
  "inname|tablet|wekker|maaltijd|ontbijt|avondeten|meting|weging|koffie|(?:begin|einde?) (?:van (?:je|de) )?slaap|slaap(?:begin|einde?)",
  // ru
  "при[её]м(?: пищи)?|доз[аы]|таблетк[аи]|будильник|завтрак|обед|ужин|измерение|взвешивание|кофе|(?:начало|конец) сна",
  TR.event,
  // ko, zh-CN
  "복용|알람|식사|점심|측정|커피|수면 (?:시작|종료)|服药|用药|闹钟|早餐|午餐|晚餐|测量|称重|咖啡|睡眠(?:开始|结束)",
].join("|");
/** Not with an hour unit: "je training van 5:12 uur" is a length. */
const TRAINING =
  "workout|training|run|lauf|séance|course|entraînement|entrenamiento|carrera|treino|corrida|allenamento|corsa|trening|bieg|loop|тренировка|пробежка|antrenman(?:ı|ınız)?|koşu(?:su|nuz)?|운동(?!했|하)|달리기|训练|跑步|锻炼";
const LINK = "(?<link>(?:of|at|de|du|del|di|van|von|um|z|o|на|в|à)\\s+)?";

const besideEvent = (event: string) => ({
  before: new RegExp(`(?<!\\p{L})(?:${event})\\s*${LINK}$`, "iu"),
  after: new RegExp(
    `^(?:[\\s-]*|\\s*的)(?:${event})(?!-|(?![\\p{sc=Hangul}\\p{sc=Han}])\\p{L})`,
    "iu",
  ),
});
const EVENT_BESIDE = besideEvent(EVENT);
const EVENT_BESIDE_BARE = besideEvent(`${EVENT}|${TRAINING}`);

/**
 * In front of the event's name: "with the tablet 5:12, without it 7:47", "after
 * your workout 5:12". The figure is then what the event is compared or set
 * against, not its time.
 */
const RELATED_TO_EVENT = new RegExp(
  `${words(
    "with|without|after|before|until|till|since|despite",
    "mit|ohne|nach|vor|bis|seit|trotz",
    "avec|sans|après|avant|jusqu|depuis|malgré",
    "con|sin|tras|después|antes|hasta|desde",
    "com|sem|após|depois|até",
    "senza|dopo|prima|fino",
    "ze?|bez|po|przed|do",
    "met|zonder|na|v[oó][oó]r|tot|sinds",
    "со?|без|после|до|перед",
  )}(?!\\p{L})['’\\s]*(?:\\p{L}+['’\\s]\\s*){0,2}$`,
  "iu",
);

/**
 * "Slept until 6:35". The same word bounds a change ("spadł do 5:12", "caiu
 * até 5:12"), so it marks a time of day only straight after a verb for sleep.
 */
const SLEPT_UNTIL =
  /(?:(?<!\p{L})(?:dorm\p{L}+|durm\p{L}+|spał\p{L}*|спал\p{L}*)(?:\s+(?:encore|de nouveau|de novo|de nuevo|otra vez|dalej|znowu|снова|дальше))?\s+(?:jusqu['’]à|hasta|até|do|до)\s+|睡到\s*)$/iu;
/** "Awake around 3:20"; "awake for 0:40" is a length. */
const AWAKE_AT =
  /(?<!\p{L})(?:awake (?:around|about)|éveillée?s? (?:à|vers))\s+$/iu;
/** "Sleep started 23:05 and ended 6:35", "Inicio del sueño 23:05, fin 6:35". */
const END_OF_SPAN =
  /\d:\d\d(?:\s*[,，]|\s+(?:and|und|et|y|e|i|en|и))\s*(?:ended?|endete|fine?|fim|koniec|einde?|конец|bit[iİ]ş[iİ]?|종료|结束)\s*$/iu;
/** "la 1:10", "l'1:10": Spanish and Italian give one o'clock the singular. */
const ONE_O_CLOCK = /(?<!\p{L})(?:la\s+|(?:dal|al)?l['’])$/iu;

/** "5:12 of sleep", "5:12 uur slaap", "5:12 a night": a length, "after" or not. */
const LENGTH_AFTER = new RegExp(
  `^\\s*(?:(?:of|de|di|d['’])\\s*)?${words(
    "sleep|schlaf|slaap|sommeil|sueño|sono|sonno|snu|сна",
    "uyku|uyudu(?:nuz)?|uyumuş(?:sunuz)?",
    "(?:a|per|each) night|pro nacht|per nacht|par nuit|por no(?:che|ite)|(?:a|per) notte|na noc|за ночь",
  )}(?!\\p{L})`,
  "iu",
);

/** In front of the first of two figures: a length that grew, no span. */
const CHANGE_BEFORE = new RegExp(
  `${words(
    "(?:rose|increased|improved|went|gone|grew|climbed|jumped|up) from",
    "(?:passé|augmenté) de|(?:pasó|subió|aumentó|passou|subiu) de",
    "(?:passat|salit|aumentat)[oa] da|wzrósł z|вырос\\p{L}* с",
  )}\\s+$`,
  "iu",
);

/** What joins the two ends of a span of time. */
const JOIN =
  /^\s*(?:-|–|—|~|to|and|or|until|till|bis|und|oder|à|et|ou|jusqu['’]à|a|y|o|hasta(?: las)?|alle|e|tot|en|do|i|lub|às|até(?: as)?|до|и|или|ile|ila|ve|['’][dt][ea]n|부터|에서|到|至|和)\s*$/iu;

function joined(text: string, a?: TimeFigure, b?: TimeFigure): boolean {
  return Boolean(a && b && JOIN.test(text.slice(a.end, b.start)));
}

/**
 * Two joined figures that are the ends of a night or an evening, not two
 * lengths: "23:15 to 6:45", "1:15 to 7:45". "7:47 to 5:12" is a change.
 */
function isSpanOfClock(a: TimeFigure, b: TimeFigure): boolean {
  if (LENGTH_UNIT.test(a.unit) || LENGTH_UNIT.test(b.unit)) return false;
  if (CHANGE_BEFORE.test(a.before)) return false;
  if (a.hours >= AFTERNOON) return true;
  const span =
    (b.hours * 60 + b.minutes - a.hours * 60 - a.minutes + 1440) % 1440;
  return span >= 4 * 60 && span <= 14 * 60;
}

interface Cue {
  length: boolean;
  distance: number;
  leads: boolean;
}

/** The word that names what the figure is: in its clause first, then before it. */
function nearestCue({ before, after, unit }: TimeFigure): Cue | null {
  const cues = (text: string) =>
    [...text.matchAll(unit ? CUES_WITH_UNIT : CUES)].map((m) => ({
      length: m.groups?.length !== undefined,
      start: m.index,
      end: m.index + m[0].length,
    }));
  const lead = cues(before).at(-1);
  const trail = cues(after)[0];
  const clauseStart = before.search(
    /(?:[,;:](?=\s)|[，；：、])(?!.*(?:[,;:]\s|[，；：、]))/u,
  );
  const clauseEnd = after.search(
    /[,;:](?=\s)|[，；：、]|\s(?:and|but|und|aber|et|mais|y|pero|e|ma|mas|en|maar|i|ale|и|но|ve|ama|fakat)\s/iu,
  );
  const leading = lead && {
    length: lead.length,
    distance: before.length - lead.end,
    leads: true,
  };
  const trailing = trail && {
    length: trail.length,
    distance: trail.start,
    leads: false,
  };
  const leadsInClause = lead && lead.start > clauseStart;
  const trailsInClause = trail && (clauseEnd < 0 || trail.start < clauseEnd);
  if (leading && trailing && trailsInClause) {
    return leadsInClause && leading.distance <= trailing.distance
      ? leading
      : trailing;
  }
  return leading ?? trailing ?? null;
}

/**
 * True when the figure is the time of the event named right beside it. Not
 * when a word for a length has the closer claim: "nach der Einnahme 5:12
 * geschlafen", "vom Schlafbeginn bis zum Schlafende 5:12".
 */
function isTimeOfEvent({ unit, before, after }: TimeFigure): boolean {
  const event = unit ? EVENT_BESIDE : EVENT_BESIDE_BARE;
  const lengthIn = (text: string) =>
    [...text.matchAll(CUES)].some((m) => m.groups?.length !== undefined);
  const lead = event.before.exec(before);
  if (lead) {
    // "after the dose at 21:45" links the time to the dose all the same.
    if (
      !lead.groups?.link &&
      RELATED_TO_EVENT.test(before.slice(0, lead.index))
    )
      return false;
    const unclaimed = before.slice(0, lead.index).split(/\d:\d\d|[,;]\s/u);
    return (
      !lengthIn(unclaimed.at(-1)!) &&
      !lengthIn(/^\s*[^\s，。；：、]*/u.exec(after)![0])
    );
  }
  return event.after.test(after) && !lengthIn(before.slice(-10));
}

/** Marked as a time of day by what stands right beside it. */
function isMarkedClock(figure: TimeFigure): boolean {
  const { hours, unit, before, after } = figure;
  return (
    /^uhr$/iu.test(unit) ||
    CLOCK_AFTER.test(after) ||
    CLOCK_BEFORE.test(before) ||
    AWAKE_AT.test(before) ||
    END_OF_SPAN.test(before) ||
    (!unit && SLEPT_UNTIL.test(before)) ||
    (hours === 1 && ONE_O_CLOCK.test(before)) ||
    isTimeOfEvent(figure) ||
    (hours >= DIFFERENCE_BELOW_HOURS && CLOCK_OR_DIFFERENCE_BEFORE.test(before))
  );
}

/** True when the figure at `index` states a length of time. */
export function isLength(
  text: string,
  figures: readonly TimeFigure[],
  index: number,
): boolean {
  const figure = figures[index];
  const { hours, unit, before, after } = figure;
  if (LENGTH_UNIT.test(unit)) {
    return hours < AFTERNOON || !MILITARY_BEFORE.test(before);
  }
  const cue = nearestCue(figure);
  const namesLength = [before, after].some((side) =>
    [...side.matchAll(unit ? CUES_WITH_UNIT : CUES)].some(
      (m) => m.groups?.length !== undefined,
    ),
  );
  if (!cue || !namesLength || /^uhr$/iu.test(unit)) return false;
  if (hours < AFTERNOON && LENGTH_AFTER.test(after)) return true;
  if (isMarkedClock(figure)) return false;

  const previous = figures[index - 1];
  const next = figures[index + 1];
  if (
    joined(text, previous, figure) &&
    (isSpanOfClock(previous, figure) || isMarkedClock(previous))
  )
    return false;
  if (
    joined(text, figure, next) &&
    (isSpanOfClock(figure, next) ||
      /^uhr$/iu.test(next.unit) ||
      CLOCK_AFTER.test(next.after))
  )
    return false;

  // Without a unit an afternoon hour is a time of day, unless the word for
  // sleep stands right in front ("slept for 14:30").
  if (hours >= AFTERNOON && !unit)
    return cue.length && cue.leads && cue.distance <= 5;
  return cue.length;
}
