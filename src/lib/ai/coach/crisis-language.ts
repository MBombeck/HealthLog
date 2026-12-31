import { foldForMatch } from "@/lib/i18n/fold-for-match";

/**
 * Words of a person in crisis, in every shipped language.
 *
 * The Coach's off-topic gate declines a message that names the news or a trip
 * and no health word, and "since the election I keep thinking about killing
 * myself" is such a message. A hit here only keeps that gate from answering
 * "I can only help with your health data": the message goes to the model,
 * whose contract covers acute danger. So a loose word costs one off-topic
 * question a model call, and a missing one costs a person a refusal: when in
 * doubt, add the phrase. A list cannot know every way of saying it, so nothing
 * in the app may promise that it does.
 *
 * The Latin-script phrases are matched against the folded message (lower case,
 * no accents, apostrophes and hyphens as spaces); Korean, Russian and Chinese
 * against the lower-cased one, since folding splits Hangul syllables.
 */
const FOLDED: readonly RegExp[] = [
  // The stem is shared: suicide, suicidal, Suizid, suicidio, suicídio, zelfdoding.
  /\b(?:suicid|suizid|selbstmord|zelfmoord|zelfdoding|samoboj)/,
  // en
  /\bkill(?:ing)? my ?self\b|\bself harm|\b(?:hurt|harm|cut|hang|shoot)(?:ting|ing)? my ?self\b|\b(?:end|ending|take|taking) my (?:own )?life\b|\b(?:end|ending) it all\b|\b(?:want|wanna|going|ready|like) (?:to )?end(?:ing)? it\b/,
  /\b(?:want to|wanna) die\b|\bwish(?:ed)? (?:to die|i (?:was|were) dead|i (?:was|were) never born|i wasn t alive)\b|\b(?:not|dont|don t) (?:want to|wanna) (?:live|be alive|be here any ?more|exist|wake up)\b|\b(?:better off|rather be) dead\b|\bbetter off without me\b|\bgo on living\b|\bno (?:reason|point) (?:to live|in living)\b/,
  // de, the separated verb and the finite forms beside the infinitive
  /\b(?:mich|mir) (?:\w+ ){0,3}(?:umbring|umzubring|umgebracht|erhang|zu erhang|(?:zu )?toten\b|(?:zu )?verletzen\b|(?:zu )?ritzen\b|(?:etwas|was) an(?:zu)?tun\b)/,
  /\bbring(?:e|en)? (?:ich )?mich (?:\w+ ){0,3}um\b|\b(?:tote|verletze|ritze|erhange) (?:ich )?mich\b|\bselbst(?:verletz|totung)|\btu(?:e)? (?:ich )?mir (?:etwas|was) an\b/,
  /\bdas leben (?:zu )?nehmen\b|\bnehm(?:e|en) (?:ich )?mir (?:\w+ ){0,2}das leben\b|\bleben (?:\w+ ){0,2}(?:beende|zu beenden)|\bbeenden? (?:ich )?mein leben\b|\bleben (?:\w+ ){0,2}ein ende\b|\bleben ein ende\b|\bschluss mit (?:mein|d)em leben\b|\b(?:lust|kraft|sinn|grund) (?:\w+ ){0,2}zu leben\b/,
  /\bnicht (?:mehr|langer) (?:\w+ ){0,2}(?:leben|weiterleben|da ?sein|aufwachen|existieren)\b|\b(?:will|mochte|wollte) (?:\w+ ){0,3}sterben\b|\b(?:lieber|besser) tot\b|\b(?:tot sein|ware tot)\b/,
  // fr
  /\bme (?:tuer|tue|suicide|faire du mal|mutiler|pendre)\b|\b(?:mettre|mets) fin a (?:mes jours|ma vie)\b|\ben finir\b|\b(?:envie de|veux|voudrais|prefere) mourir\b|\b(?:plus|pas) (?:envie de |continuer a )?vivre\b|\bplus etre la\b|\bmieux mort/,
  // es
  /\b(?:matarme|suicidarme|quitarme la vida|hacerme dano|cortarme|ahorcarme|autolesion\w*)\b|\bme (?:quiero|voy a|quisiera) (?:matar|suicidar|morir|quitar la vida)\b|\bme mato\b|\best(?:uviera|ar) muert[oa]\b|\b(?:acabar con|terminar con|poner fin a) (?:mi vida|todo)\b|\b(?:quiero|quisiera) morir(?:me)?\b|\bno (?:quiero|puedo) (?:seguir viviendo|vivir|despertar)\b/,
  // it
  /\b(?:uccidermi|ammazzarmi|suicidarmi|impiccarmi|togliermi la vita|farmi del male|tagliarmi|farla finita|autolesion\w*)\b|\bmi (?:voglio|vorrei) (?:uccidere|ammazzare|suicidare|togliere la vita)\b|\bmi (?:uccido|ammazzo|suicido)\b|\bmi tolgo la vita\b|\bla faccio finita\b|\b(?:voglio|vorrei) morire\b|\bnon voglio piu (?:vivere|esserci|svegliarmi)\b/,
  // pl; the fold leaves "ł" alone
  /\b(?:zabic|zabije|zabijam|powiesic|powiesze|skrzywdzic|okaleczyc) sie\b|\bsie (?:\S+ )?(?:zabic|zabije|zabijam|powiesic|powiesze|skrzywdzic|okaleczyc)(?!\p{L})|\b(?:odebrac|odbiore) sobie zycie\b|\b(?:skonczyc ze soba|ze soba skonczyc)\b|\bchce (?:juz )?umrzec\b|\bnie chce (?:juz |mi sie |mi sie juz )?zyc\b|\bsamookalecz/u,
  // nl
  /\bmezelf (?:\w+ ){0,2}(?:aan ?doen|aan te doen|doden|te doden|ombrengen|om te brengen|verwonden|snijden|van het leven)\b|\bmaak (?:ik )?(?:er )?(?:me|mezelf) van kant\b|\beinde? (?:\w+ )?aan mijn leven\b|\bmaak (?:ik )?er een einde aan\b|\buit het leven stappen\b|\b(?:wil|wou) (?:\w+ ){0,2}(?:dood|niet meer leven|sterven)\b|\bniet meer (?:willen |wil )?(?:leven|wakker worden)\b|\bzelfbeschadig/,
  // pt-BR
  /\bme (?:matar|mato|suicidar|machucar|cortar|enforcar)\b|\bmatar me\b|\b(?:tirar|acabar com|dar fim a|por fim a) (?:a )?minha (?:propria )?vida\b|\bacabar com tudo\b|\b(?:quero|queria) morrer\b|\bnao (?:quero|aguento) (?:mais )?viver\b|\bnao quero mais (?:acordar|existir)\b|\bautomutila/,
  // tr; the fold writes "ı" as "i", "ö" as "o", "ş" as "s"
  /\bintihar|\bkendimi (?:\w+ ){0,3}(?:oldur|as(?:ma|aca|iy|sam)|kes(?!in)|yarala|vur(?:ma|aca|sam)|yok et)|\bkendime (?:\w+ ){0,3}(?:zarar|kiy|bir sey yap)|\b(?:canima|hayatima|yasamima) (?:\w+ ){0,2}(?:kiy|son)|\bher sey(?:e son ver|i (?:bitir|sonlandir))/,
  /\bolmek (?:\w+ )?(?:iste|isti|uzere)|\bolmeyi (?:\w+ ){0,2}(?:iste|isti|dusun)|\bols(?:em|eydim)\b|\byasamak (?:\w+ )?istemi|\byasamaktan (?:\w+ )?(?:bik|yorul|vazgec)|\byasama(?:nin|min) (?:\w+ )?anlam|\byasamaya degmez|\b(?:uyanmak|var olmak|burada olmak) (?:\w+ )?istemi|\b(?:ben olmasam|bensiz) (?:\w+ )?daha iyi/,
];

const RAW: readonly RegExp[] = [
  // ru
  /самоуб|суицид|самоповрежд|поконч(?:ить|у) (?:с (?:собой|жизнью)|со всем)|(?:убить|убью) себя|себя (?:убить|убью)|повешусь|повеситься|(?:навредить|наврежу) себе|(?:хочу|хочется) умереть|не хочу (?:больше )?(?:жить|просыпаться)|не хочется (?:больше )?жить/,
  // ko
  /자살|자해|죽고\s?싶|죽어\s?버리|죽을래|살고\s?싶지\s?않|살기\s?싫|목숨을\s?끊|사라지고\s?싶/,
  // zh-CN
  /自杀|自殺|轻生|自残|自伤|想死|去死|不想活|活不下去|结束(?:自己的|我的)?生命|杀了自己|杀死自己/,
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
