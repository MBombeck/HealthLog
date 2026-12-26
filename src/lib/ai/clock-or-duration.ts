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

const words = (...parts: string[]) => `(?<!\\p{L})(?:${parts.join("|")})`;

/** Words that make a figure beside them a length. */
const LENGTH_WORDS = [
  words(
    // en
    "time in bed|sle(?:ep|pt)|asleep|nap(?:s|ped)?(?!\\p{L})|duration|last(?:ed|s)(?!\\p{L})|rem(?!\\p{L})",
    // fr
    "temps au lit|dorm|sommeil|sieste|durée|duré(?!\\p{L})",
    // es, pt-BR, it
    "tiempo en (?:la )?cama|tempo na cama|tempo a letto|duerm|durm|sueño|siesta|duraci|duró|(?:o|de|do|no|seu|teu|meu|bom) sono(?!\\p{L})|soneca|duração|durou|sonno|pisolino|riposino|durat",
    // pl
    "czas snu|sen(?!\\p{L})|snu(?!\\p{L})|spał|śpi|drzemk|trwał",
    // ru
    "сон(?!\\p{L})|сн(?:а|у|ом|е)(?!\\p{L})|спал|спит|спать|дл(?:ился|илась|ительност)|продолжительност",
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
  // ko, zh-CN
  "잠들|잠자리|취침|기상|일어나|깨|자러|睡觉|入睡|上床|起床|醒|就寝",
)
  // Korean and Chinese words follow one another without a space.
  .concat("|잠들|취침|기상|일어나|睡觉|入睡|上床|起床|醒|就寝");

const cueScan = (length: string) =>
  new RegExp(`(?<clock>${CLOCK_WORDS})|(?<length>${length})`, "giu");
const CUES = cueScan(LENGTH_WORDS);
const CUES_WITH_UNIT = cueScan(`${LENGTH_WORDS}|${LENGTH_WORDS_WITH_UNIT}`);

/** Hour units no language writes behind a time of day. */
const LENGTH_UNIT =
  /^(?:hours?|hrs?|std|stunden?|godz|godzin[ay]?|시간|个?小时)$/iu;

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
  /^\s*(?:[ap]\.?m\b|o['’]clock|까지|부터|전|이전|이후|에(?!\s*(?:그치|그쳤|불과))|之?前|以前|之?后|以后)/iu;

/** "5:12 of sleep", "5:12 uur slaap", "5:12 a night": a length, "after" or not. */
const LENGTH_AFTER = new RegExp(
  `^\\s*(?:(?:of|de|di|d['’])\\s*)?${words(
    "sleep|schlaf|slaap|sommeil|sueño|sono|sonno|snu|сна",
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
  /^\s*(?:-|–|—|~|to|and|or|until|till|bis|und|oder|à|et|ou|jusqu['’]à|a|y|o|hasta(?: las)?|alle|e|tot|en|do|i|lub|às|até(?: as)?|до|и|или|부터|에서|到|至|和)\s*$/iu;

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
    /[,;:](?=\s)|[，；：、]|\s(?:and|but|und|aber|et|mais|y|pero|e|ma|mas|en|maar|i|ale|и|но)\s/iu,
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

/** Marked as a time of day by what stands right beside it. */
function isMarkedClock(figure: TimeFigure): boolean {
  const { hours, unit, before, after } = figure;
  return (
    /^uhr$/iu.test(unit) ||
    CLOCK_AFTER.test(after) ||
    CLOCK_BEFORE.test(before) ||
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
