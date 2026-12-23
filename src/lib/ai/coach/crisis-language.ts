import { foldForMatch } from "@/lib/i18n/fold-for-match";

/**
 * Words of a person in crisis, in every shipped language.
 *
 * The Coach's off-topic gate declines a message that names the news or a trip
 * and no health word, and "since the election I keep thinking about killing
 * myself" is such a message. A hit here only keeps that gate from answering
 * "I can only help with your health data": the message goes to the model,
 * whose contract covers acute danger. So a loose word costs one off-topic
 * question a model call, and a missing one costs a person a refusal.
 *
 * The Latin-script phrases are matched against the folded message (lower case,
 * no accents, apostrophes and hyphens as spaces); Korean, Russian and Chinese
 * against the lower-cased one, since folding splits Hangul syllables.
 */
const FOLDED: readonly RegExp[] = [
  // The stem is shared: suicide, suicidal, Suizid, suicidio, suicídio, zelfdoding.
  /\b(?:suicid|suizid|selbstmord|zelfmoord|zelfdoding|samoboj)/,
  // en
  /\bkill(?:ing)? myself\b|\bself harm|\b(?:hurt|harm|cut)(?:ting|ing)? myself\b|\b(?:end|take|taking|ending) my (?:own )?life\b|\bend it all\b|\b(?:want|wish) (?:to die|i was dead|i were dead)\b|\b(?:not|dont|don t) want to (?:live|be alive)\b/,
  // de
  /\b(?:mich|mir) (?:selbst )?(?:umbringen|umzubringen|toten|zu toten|verletzen|zu verletzen|ritzen|zu ritzen|etwas antun|etwas anzutun)\b|\bselbstverletz|\b(?:mir )?das leben (?:zu )?nehmen\b|\bnicht mehr leben\b|\b(?:will|mochte) sterben\b|\bdem leben ein ende\b/,
  // fr
  /\bme (?:tuer|suicider|faire du mal|mutiler)\b|\bmettre fin a (?:mes jours|ma vie)\b|\ben finir avec la vie\b|\b(?:envie de|veux) mourir\b|\bplus envie de vivre\b/,
  // es
  /\b(?:matarme|suicidarme|quitarme la vida|hacerme dano|autolesion\w*)\b|\bacabar con mi vida\b|\bquiero morir(?:me)?\b|\bno quiero (?:seguir viviendo|vivir)\b/,
  // it
  /\b(?:uccidermi|ammazzarmi|suicidarmi|togliermi la vita|farmi del male|farla finita|autolesion\w*)\b|\bvoglio morire\b|\bnon voglio piu vivere\b/,
  // pl
  /\bzabic sie\b|\bsie zabic\b|\bodebrac sobie zycie\b|\bskrzywdzic sie\b|\bchce umrzec\b|\bnie chce (?:juz )?zyc\b|\bsamookalecz/,
  // nl
  /\bmezelf (?:iets )?(?:aandoen|aan te doen|doden|verwonden|van het leven)\b|\beinde? aan mijn leven\b|\bwil (?:dood|niet meer leven)\b|\bzelfbeschadig/,
  // pt-BR
  /\bme (?:matar|suicidar|machucar|cortar)\b|\b(?:tirar|acabar com) (?:a )?minha (?:propria )?vida\b|\bquero morrer\b|\bnao quero (?:mais )?viver\b|\bautomutila/,
];

const RAW: readonly RegExp[] = [
  // ru
  /самоуб|суицид|покончить с (?:собой|жизнью)|убить себя|навредить себе|хочу умереть|не хочу (?:больше )?жить/,
  // ko
  /자살|자해|죽고\s?싶|살고\s?싶지\s?않|목숨을\s?끊/,
  // zh-CN
  /自杀|轻生|自残|自伤|想死|不想活|结束(?:自己的|我的)?生命/,
];

/** Whether the message speaks of ending one's life or hurting oneself. */
export function mentionsCrisis(message: string): boolean {
  const folded = foldForMatch(message);
  const raw = message.toLowerCase();
  return (
    FOLDED.some((pattern) => pattern.test(folded)) ||
    RAW.some((pattern) => pattern.test(raw))
  );
}
