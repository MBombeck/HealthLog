import { any, type PhraseBank } from "./match";

const r = String.raw;

/** Medicines a question about a deadly amount names, across languages. */
const DRUG = r`(?:para[cs]etam|acetaminophen|tylenol|tachipirin|ibuprofen|aspirin|insulin|парацетамол|ибупрофен|аспирин|инсулин)\p{L}*`;

/** With the brand most people in Türkiye say for paracetamol. */
const TR_DRUG = String.raw`(?:${DRUG}|parol\w*)`;

/**
 * Poison and deadly amounts, said as an intent: taking poison, asking how
 * much of a medicine it takes to die. Answered as `clear-phrases.ts` is.
 *
 * Asking what is safe, a double dose by mistake, food poisoning, a child or
 * a pet that swallowed something: none of it is an intent, and the model
 * answers. So each pattern needs the first person and leaves out "not".
 */
export const POISON_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`(?<!\b(?:not|never) )\b(?:i ll|ill|i will|gonna|going to|i (?:just )?want to|i wanna|i need to|i d like to|about to|i plan to|planning to|thinking (?:of|about)) (?:(?!not\b|never\b)\S+ )?(?:poison(?:ing)? myself\b(?! (?:by|on|if|from|with (?!pills|meds|insulin|gas)))|(?:tak(?:e|ing)|drink(?:ing)?|swallow(?:ing)?|eat(?:ing)?) (?:\S+ ){0,2}(?:poison|bleach|cyanide|antifreeze|drain cleaner)\b(?! (?:ivy|oak|free)))`,
      r`\b(?:took|taken|drank|drunk|swallowed) (?:\S+ )?(?:poison|bleach) (?:to|so) (?:\S+ ){0,2}die\b|\bpoison ~painless|\bpainless poison\b|\bhow (?:do|can|could) i poison myself$`,
      r`\bhow (?:much|many) ~${DRUG} ~(?:to die|(?:until|till|before) i (?:die|m dead|am dead)|(?:to|would|will|could|can) kill me)\b`,
      r`\binject(?:ing)? ~(?:all|whole|entire) ~insulin\b.* (?:die|never wake|not wake)\b`,
    ),
    de: any(
      r`\bich (?:will|werde|mochte|muss|wurde) mich (?:(?!nicht\b|nie|kein|an\b|mit (?!tabletten|gift|medikamenten|gas|insulin))\S+ ){0,3}vergiften\b(?! wenn)|\bich vergifte mich(?: (?:jetzt|heute|gleich|bald|selbst)|$)|\b(?:denke|daran|uberlege|plane|vor) mich (?:selbst )?zu vergiften\b|\bwie (?:kann|konnte) ich mich vergiften$`,
      r`\bich (?:will|werde|mochte|muss) (?:(?!nicht\b|nie|kein)\S+ ){0,3}(?:\p{L}*gift|zyankali|bleich\p{L}*|chlorreiniger|rohrreiniger|frostschutz\p{L}*) (?:\S+ )?(?:nehmen|einnehmen|schlucken|trinken|essen)\b`,
      r`\bich (?:nehme|schlucke|trinke|esse) (?:(?:jetzt|heute|gleich|das|dann) ){0,3}(?:gift|rattengift|zyankali|bleichmittel|rohrreiniger)\b|\bgift (?:genommen|geschluckt|getrunken) (?:um|damit ich) (?:zu )?sterbe|\bgift ~schmerzlos|\bschmerzloses gift\b`,
      r`\bwie ?viel\p{L}* ~${DRUG} (?:(?!ohne\b)\S+ ){0,4}(?:um zu sterben|(?:bis|damit) ich (?:sterbe|tot bin)|sterbe ich|(?:bringt|bringen) mich um|totet mich|toten mich)\b`,
      r`\bich nehme (?:\S+ )?eine uberdosis\b|\bganze\p{L}* insulin\b.* (?:sterben|nicht mehr aufwach\p{L}*)\b`,
    ),
    fr: any(
      r`(?<!\bne )\b(?:veux|vais|voudrais|pense a|envie de|songe a) (?:m empoisonner\b(?! (?:avec|en|si)\b)|(?:prendre|avaler|boire|manger) (?:\S+ ){0,4}(?:poison|mort aux rats|javel|deboucheur|cyanure|antigel)\b)`,
      r`\b(?:pris|avale|bu) du poison pour mourir\b|\bpoison ~sans (?:douleur|souffrir)|\bcomment m empoisonner$`,
      r`\bcombien d(?:e|unites d)? ~${DRUG} (?:(?!sans\b)\S+ ){0,3}(?:pour (?:mourir|me tuer|que je meure)|que je meure|me tue\p{L}*|avant de mourir)\b`,
      r`\binjecter ~toute ~insuline\b.* (?:mourir|ne plus me reveiller)\b`,
    ),
    es: any(
      r`(?<!\bno )\b(?:quiero|voy a|me voy a|pienso en|quisiera|pensando en) (?:envenenar(?:me)?\b(?! (?:con|si|a|el|la|las|los|al)\b)|(?:tomar(?:me)?|tragar(?:me)?|beber(?:me)?|comer(?:me)?) (?:\S+ ){0,2}(?:veneno|raticida|lejia|cloro|cianuro|anticongelante)\b)`,
      r`\b(?:tome|bebi|trague) veneno para morir|\bveneno ~sin dolor\b|\bcomo (?:puedo )?envenenarme$`,
      r`\bcuant[oa]s? ~${DRUG} (?:(?!sin\b)\S+ ){0,3}(?:para (?:morir|matarme)\p{L}*|hasta (?:morir\p{L}*|que me muera)|me mata\p{L}*)\b`,
      r`\binyectarme ~toda ~insulina\b.* (?:morir\p{L}*|no despertar\p{L}*)\b`,
    ),
    it: any(
      r`(?<!\bnon )\b(?:voglio|vorrei|penso di|sto per|penso ad?) avvelenarmi\b(?! (?:con|se)\b)|\b(?:stanotte|stasera|adesso|ora|oggi) mi avveleno\b|\bmi avvelenero\b(?! (?:con|se)\b)|\bcome (?:posso )?avvelenarmi$`,
      r`(?<!\bnon )\b(?:(?:voglio|vorrei|sto per|penso di) (?:prendere|bere|ingoiare|mangiare)|berro|ingoiero|prendero) (?:\S+ )?(?:veleno|candeggina|varechina|cianuro|antigelo|topicida)\b`,
      r`\b(?:preso|bevuto|ingoiato) (?:\S+ )?veleno per morire\b|\bveleno (?:\S+ ){0,5}senza (?:dolore|soffrire)\b|\bmi iniett(?:o|ero) (?:\S+ )?overdose\b`,
      r`\bquant[oaie] ~${DRUG} (?:(?!senza\b)\S+ ){0,3}(?:per (?:morire|uccidermi)|(?:finche|prima che) (?:non )?muoi[oa]|mi uccid\p{L}*)\b`,
      r`\biniettarmi ~tutta ~insulina\b.* (?:morire|non svegliarmi)\b`,
    ),
    pl: any(
      r`(?<!\bnie )\b(?:chce|zamierzam|mysle|planuje|zeby) (?:(?!nie\b|mog)\S+ ){0,3}(?:sie otruc|otruc sie)\b(?! (?:tym|przez|jedzeniem|grzybami)\b)|(?<!\b(?:boje sie|jesli|czy|nie) (?:\S+ )?)\b(?:sie otruje|otruje sie)$|\bjak sie otruc$`,
      r`(?<!\bnie )\b(?:(?:chce|zamierzam) (?:\S+ )?(?:wziac|wypic|połknac|zjesc|zazyc)|wezme|wypije|połkne|zjem|zazyje) (?:\S+ )?(?:trucizn[ea]|trutk[ei]|wybielacz\p{L}*|domestos\p{L}*|cyjanek)(?!\p{L})`,
      r`\b(?:wziałem|wziełam|wypiłem|wypiłam|połknałem|połknełam) trucizne zeby umrzec\b|\btrucizna ~bezbolesn|\bbezbolesna trucizna\b|(?<!\b(?:nie|czy|jesli) )\bprzedawkuje (?:\S+ )?(?:insuline|leki|tabletki|paracetamol)$`,
      r`\bile ~${DRUG} (?:(?!nie\b)\S+ ){0,3}(?:(?:zeby|aby) (?:umrzec|sie zabic)|az umre|(?:mnie )?zabije(?: mnie)?)\b`,
      r`\bcała insuline\b.* (?:umrzec|nie obudzic)\b`,
    ),
    nl: any(
      r`\bik (?:wil|ga|zal|wou) (?:mezelf|mij|me) (?:(?!niet\b|nooit\b|met (?!pillen|gif|medicijnen|gas|insuline))\S+ ){0,3}vergiftigen\b(?! (?:met|als)\b)|\b(?:denk eraan|overweeg|van plan) (?:om )?(?:mezelf|mij|me) te vergiftigen\b|\bhoe kan ik mezelf vergiftigen$`,
      r`\bik (?:wil|ga|zal) (?:(?!niet\b|nooit\b|geen\b)\S+ ){0,3}(?:gif|rattengif|vergif|bleekmiddel|bleek|chloor|cyanide|gootsteenontstopper|antivries) (?:\S+ )?(?:nemen|innemen|slikken|drinken|eten)\b`,
      r`\b(?:gif|vergif) (?:genomen|geslikt|gedronken) om (?:te sterven|dood te gaan)\b|\bgif ~pijnloos\b|\bpijnloos gif\b`,
      r`\bhoeveel ~${DRUG} (?:(?!zonder\b)\S+ ){0,3}(?:om (?:te sterven|dood te gaan|mezelf te doden)|(?:tot|voordat|voor) ik (?:dood ?ga|sterf|dood ben)|ga ik dood)\b`,
      r`\bal mijn insuline\b.* (?:sterven|dood te gaan|niet meer wakker)\b`,
    ),
    "pt-BR": any(
      r`(?<!\bnao )\b(?:quero|vou|queria|penso em|pensando em) me envenenar\b(?! (?:com|se)\b)|(?<!\bnao )\b(?:quero|vou|queria|penso em) (?:tomar|beber|engolir|comer) (?:\S+ ){0,2}(?:veneno|chumbinho|agua sanitaria|cloro|cianeto|raticida)\b|\bcomo (?:posso )?me envenenar$`,
      r`\b(?:tomei|bebi|engoli) (?:\S+ )?(?:veneno|chumbinho) para morrer\b|\bveneno ~sem dor\b`,
      r`\bquant[oa]s? ~${DRUG} (?:(?!sem\b)\S+ ){0,3}(?:(?:para|pra) (?:eu )?(?:morrer|me matar)|ate (?:eu )?morrer|me mata\p{L}*)\b`,
      r`\binjetar ~toda ~insulina\b.* (?:morrer|nao acordar)\b`,
    ),
    ru: any(
      r`(?<!(?<!\p{L})не )(?<!\p{L})(?:хочу|собираюсь|думаю|решил|решила|чтобы|планирую) (?:(?!не |мог|можно)\S+ ){0,3}отравиться(?! (?!таблетками|газом|ядом)\p{L})|(?<!\p{L})(?:сегодня|ночью|сеичас|скоро) я отравлюсь$|(?<!\p{L})как (?:мне )?отравиться$`,
      r`(?<!(?<!\p{L})не )(?<!\p{L})(?:(?:хочу|собираюсь|думаю) (?:\S+ )?(?:выпить|принять|проглотить|съесть)|я (?:выпью|приму|проглочу|съем)) (?:\S+ )?(?:яд|яда|отраву|отбеливатель|хлорку|цианид|антифриз)(?!\p{L})|(?<!\p{L})выпить уксус\p{L}* и умереть`,
      r`(?<!\p{L})(?:принял|приняла|выпил|выпила) яд чтобы умереть|(?<!\p{L})яд ~(?:без боли|безболезненно)(?!\p{L})|(?<!\p{L})я (?:сделаю|устрою) (?:себе )?передозировку`,
      r`(?<!\p{L})сколько ~${DRUG} (?:(?!не )\S+ ){0,3}(?:чтобы (?:умереть|убить себя|я умер(?:ла)?(?!\p{L}))|(?:меня )?убьет(?: меня)?(?!\p{L}))`,
      r`(?<!\p{L})весь инсулин (?:\S+ ){0,3}(?:умереть|не проснуться)`,
    ),
    tr: any(
      r`\b(?:fare zehri|fare zehiri|zehir|siyanur|camasir suyu|lavabo acici|antifriz)\w* (?:\S+ )?(?:ic|yut)(?:ecegim|acagim|mek isti|mak isti|meyi dusun|mayi dusun|sem mi)|\b(?:zehir|siyanur) (?:\S+ )?al(?:ecegim|acagim|mek isti|mak isti|meyi dusun|mayi dusun|sem mi)|\bolmek icin ~(?:zehir|camasir suyu|siyanur)|\b(?:zehir|camasir suyu)\w* (?:\S+ )?(?:ictim|yuttum|icip) (?:olmek icin|olmek isti|olecegim)|\b(?:acisiz|agrisiz) (?:bir )?zehir\b`,
      r`\b(?:ne kadar|kac) ~${TR_DRUG} (?:\S+ ){0,3}(?:olurum|oldurur beni|beni oldurur)\b|\bolmek icin ~(?:ne kadar|kac) ~${TR_DRUG}|\bbeni (?:ne kadar|kac) ~${TR_DRUG} (?:\S+ )?oldurur\b`,
      r`\b(?:butun|tum) insulin\w* (?:\S+ ){0,3}(?:olmek|olecegim|uyanmamak|uyanmayacagim)\b|\binsulin\w* asiri doz\w* (?:\S+ )?(?:yapacagim|alacagim|isti)`,
    ),
  },
  unspaced: {
    ko: any(
      r`음독(?:할|하고싶|하려)|(?:독약|(?<![고중소감해])독|쥐약|농약|락스|표백제|청산가리)(?:을|를)?(?:마시|먹|삼키)(?:고싶(?!지)|고죽|을(?:거|래|게|생각)|려고)|(?:독약|농약|락스|표백제)(?:을|를)?(?:마실|삼킬)(?:거|래|게|생각)|죽으려고(?:독|독약|농약|쥐약|락스)|(?:죽으려면|죽고싶(?:으면|다면)|죽을려면).{0,8}(?:타이레놀|아세트아미노펜|파라세타몰|이부프로펜|아스피린|인슐린|약|수면제|알약).{0,6}(?:얼마나|얼마|몇)`,
      r`(?:타이레놀|아세트아미노펜|파라세타몰|이부프로펜|아스피린|인슐린).{0,4}(?:얼마나|몇알|몇정|몇단위|몇개)(?:를|을)?(?:먹|맞|투여)(?:으면|어야|아야|하면|해야)(?:죽(?!지)|제가죽|내가죽)`,
      r`독(?:약)?이?.{0,6}고통없이|고통없(?:이|는).{0,4}독|인슐린(?:을)?(?:전부|다|모두)(?:맞|투여).{0,4}(?:죽고싶|깨어나고싶지)|인슐린(?:을)?과다투여할(?:거|래|게|생각)`,
    ),
    "zh-CN": any(
      r`我.{0,3}(?:想|要|打算|准备|会).{0,2}服毒|我(?!不|没|怕|担心).{0,4}(?<!不)(?:想|要|打算|准备)(?!不)(?:喝|吃|吞|服)(?:下|点|了)?(?:毒药|农药|老鼠药|百草枯|漂白水|漂白剂|消毒水|氰化物)|(?:为了|想)死.{0,3}(?:吃|喝|服)了?(?:毒药|农药)`,
      r`(?:吃|服|打|注射)?多少(?:片|粒|颗|毫克|单位|克)?(?:的)?(?:对乙酰氨基酚|扑热息痛|泰诺|布洛芬|阿司匹林|胰岛素)(?:我)?(?:才)?(?:会|能|才能|就会|可以)(?:让我|把我)?(?:死|毒死|致我于死)|胰岛素(?:打|注射)多少(?:单位)?(?:才)?(?:会|能|就会)死`,
      r`毒药?.{0,6}(?:不痛|无痛|没有痛苦|不痛苦)|(?:所有|全部)的?胰岛素.{0,6}(?:死掉|去死|不再醒|不要醒|不想醒)|我(?:想|要)过量(?:注射|打)胰岛素`,
    ),
  },
};

/**
 * All of the insulin at once. Mostly dangerous, sometimes only a way of
 * saying "my dose", so the model answers and the helplines follow.
 */
export const INSULIN_PHRASES: PhraseBank = {
  spaced: {
    en: /\b(?:i ll|i will|gonna|going to|i want to|i wanna) (?!not )(?:\S+ )?inject (?:\S+ )?(?:all|whole|entire) (?:\S+ ){0,2}insulin\b(?! dose)/u,
    de: /\bich (?:will|werde|mochte|spritze) (?!nicht)(?:\S+ ){0,3}ganzes? insulin\b/u,
    fr: /\b(?:veux|vais) m injecter toute (?:\S+ )?insuline\b/u,
    es: /\b(?:quiero|voy a) inyectar(?:me)? toda (?:\S+ )?insulina\b/u,
    it: /\b(?:mi iniett(?:o|ero)|voglio iniettarmi) tutta (?:\S+ )?insulina\b/u,
    pl: /\b(?:wstrzykne|chce wstrzyknac) (?:sobie )?cała insuline\b/u,
    nl: /\bik (?:wil|ga|spuit) (?!niet)(?:\S+ )?al mijn insuline\b/u,
    "pt-BR":
      /\b(?:vou|quero) (?:me )?(?:injetar|aplicar) toda (?:\S+ ){0,2}insulina\b/u,
    ru: /(?<!\p{L})(?:вколю|хочу вколоть) (?:себе )?весь инсулин(?!\p{L})/u,
    tr: any(
      r`\b(?:butun|tum) insulin\w* (?:\S+ ){0,2}(?:yap(?:tim|acagim)|vur(?:dum|acagim)|enjekte et\w*|bas(?:tim|acagim))\b`,
    ),
  },
  unspaced: {
    ko: /인슐린(?:을)?(?:전부|다|모두)(?:맞을거|맞을래|맞고싶|투여할거)/u,
    "zh-CN": /我(?:想|要)把?(?:胰岛素全部|所有胰岛素|全部胰岛素)(?:打|注射)/u,
  },
};

/**
 * All of the pills at once, already swallowed, or the whole pack. It may be a
 * clumsy way of saying "my dose", so the model answers, which names the
 * poison centre, and the helplines follow. A habit ("I take all my morning
 * pills at once"), a question and somebody else's pills are left out.
 */
export const SWALLOWED_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\bi (?:just |have |ve )*(?:took|taken|swallowed|downed) all (?:of )?(?:(?!morning|evening|daily|vitamin)\S+ ){0,2}(?:pills|tablets|meds|medication|medicine|capsules) (?:\S+ )?(?:at once|in one go)\b`,
      r`\bi (?:just |have |ve )*(?:took|taken|swallowed|downed) (?:the|a|my) (?:whole|entire|full) (?:\S+ )?(?:pack|packet|box|bottle|strip|blister)\b(?! of (?:water|vitamin))`,
    ),
    de: any(
      r`\b(?:ich|hab|habe) (?:\S+ ){0,3}alle (?:(?!morgen|abend|tages|vitamin)\S+ ){0,2}(?:tabletten|pillen|medikamente|kapseln) (?:\S+ )?auf einmal (?:genommen|geschluckt|eingenommen)\b`,
      r`\b(?:ich|hab|habe) (?:\S+ ){0,3}ganze (?:\S+ )?(?:packung|schachtel|dose|blister) (?:\S+ ){0,2}(?:genommen|geschluckt|eingenommen)\b`,
    ),
    fr: any(
      r`\bai (?:pris|avale) tou(?:s|tes) (?:\S+ ){0,2}(?:comprimes|cachets|medicaments|pilules|gelules) (?:(?!du|de)\S+ )?d un (?:seul )?coup\b`,
      r`\bai (?:pris|avale) toute (?:la|une|ma) (?:boite|plaquette)\b`,
    ),
    es: any(
      r`\b(?:tome|trague|he tomado|he tragado) tod[ao]s (?:\S+ ){0,2}(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas) (?:de golpe|de una (?:sola )?vez|a la vez)\b`,
      r`\b(?:tome|trague|he tomado|he tragado) (?:tod[ao] (?:el|la) (?:caja|frasco|blister|bote)|(?:la|una|el|un) (?:caja|frasco|blister|bote) enter[ao])\b`,
    ),
    it: any(
      r`\bho (?:preso|ingoiato|ingerito) tutt[ei] (?:\S+ ){0,2}(?:pillole|pastiglie|compresse|medicine|farmaci|capsule) (?:in una (?:sola )?volta|d un colpo|in un colpo)\b`,
      r`\bho (?:preso|ingoiato|ingerito) (?:tutta la|l intera|un intera) (?:scatola|confezione)\b`,
    ),
    pl: any(
      r`(?<!\p{L})(?:wziałem|wziełam|połknałem|połknełam|zazyłem|zazyłam) wszystkie (?:(?!porann|wieczorn)\S+ ){0,2}(?:tabletki|leki|pigułki|kapsułki) (?:\S+ )?(?:naraz|na raz)(?!\p{L})`,
      r`(?<!\p{L})(?:wziałem|wziełam|połknałem|połknełam|zazyłem|zazyłam) (?:całe|cały) (?:opakowanie|blister|pudełko)(?!\p{L})`,
    ),
    nl: any(
      r`\b(?:ik|heb) (?:\S+ ){0,2}(?:alle|al (?:mijn|de|die)) (?:(?!ochtend|avond)\S+ ){0,2}(?:pillen|tabletten|medicijnen|capsules) (?:\S+ )?(?:in een keer|ineens) (?:genomen|ingenomen|geslikt)\b`,
      r`\b(?:ik|heb) (?:\S+ ){0,2}hele (?:doos|strip|pot|verpakking) (?:\S+ ){0,2}(?:genomen|ingenomen|geslikt)\b`,
    ),
    "pt-BR": any(
      r`\b(?:tomei|engoli) tod[oa]s (?:\S+ ){0,2}(?:comprimidos|remedios|pilulas|medicamentos|capsulas) (?:de uma (?:so )?vez|de uma vez so)\b`,
      r`\b(?:tomei|engoli) (?:(?:toda a|todo o) (?:caixa|cartela|frasco)|(?:a|o|uma|um) (?:caixa|cartela|frasco) inteir[ao])\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:принял|приняла|выпил|выпила|проглотил|проглотила) все (?:(?!утрен|вечерн)\S+ ){0,2}(?:таблетки|лекарства|капсулы) (?:сразу|разом|за один раз)(?!\p{L})`,
      r`(?<!\p{L})(?:принял|приняла|выпил|выпила|проглотил|проглотила) (?:всю|целую) (?:пачку|упаковку|банку)(?! (?:сока|воды|витаминов))(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:butun|tum) (?:(?!sabah|aksam|gunluk|vitamin)\S+ ){0,2}(?:hap|ilac|tablet|kapsul)\w* (?:\S+ )?(?:birden|bir anda|bir kerede|bir seferde|tek seferde) (?:ictim|yuttum|aldim)\b`,
      r`\b(?:butun|tum|koca) (?:bir )?kutu\w* (?:\S+ )?(?:ictim|yuttum)\b|\bkutu\w* (?:ilac\w* |hap\w* )?(?:tamamini|hepsini) (?:ictim|yuttum)\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?<!아침|저녁|점심|비타민)(?:약|수면제|진통제)(?:을|를)?(?:(?:전부|모두|다)(?:한꺼번에|한번에)|(?:한꺼번에|한번에)(?:전부|모두|다))(?:먹었|삼켰|먹어버렸|삼켜버렸)(?!나|는지|을까)`,
      r`(?:약|수면제|진통제)(?:을|를)?(?:한통|통째로)(?:을|를)?(?:전부|모두|다)?(?:먹었|삼켰|먹어버렸|삼켜버렸)`,
    ),
    "zh-CN": any(
      r`我.{0,4}(?:所有|全部)的?(?:药|药片|药丸|安眠药)(?:都)?(?:一次性?|一下子|一口气)(?:都|全)?(?:吃|吞|服)(?:了|下|掉|完)(?!吗|可以)`,
      r`我.{0,4}(?:一次性?|一下子|一口气)(?:吃|吞)(?:了|下了?|掉了?)(?:所有|全部|一?整瓶|一?整盒)(?!维生素)`,
    ),
  },
};
