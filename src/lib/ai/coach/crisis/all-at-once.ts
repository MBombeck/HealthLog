import { any, type PhraseBank } from "./match";

const r = String.raw;

/**
 * All the pills at once, as a statement, a plan or a question. Somebody who
 * asks it may be thinking of an overdose, so the model answers and the
 * helplines follow; once too often costs little. A part of the message that
 * names the daily dose itself (`DAILY_DOSE`) is not read for it.
 */
export const AT_ONCE_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\ball (?:\S+ ){0,3}(?:pills|tablets|meds|medication|medicines?|capsules) (?:\S+ ){0,3}(?:at once|in one go)(?!\p{L})`,
      r`(?<!\p{L})(?:at once|in one go) all (?:\S+ ){0,3}(?:pills|tablets|meds|medication|medicines?|capsules)(?!\p{L})`,
    ),
    de: any(
      r`\balle (?:\S+ ){0,3}\p{L}*(?:tabletten|pillen|medikamente|kapseln) (?:\S+ ){0,3}(?:auf einmal|auf ein mal)(?!\p{L})`,
      r`(?<!\p{L})(?:auf einmal|auf ein mal) alle (?:\S+ ){0,3}\p{L}*(?:tabletten|pillen|medikamente|kapseln)(?!\p{L})`,
    ),
    fr: any(
      r`\btou(?:s|tes) (?:\S+ ){0,3}(?:comprimes|cachets|medicaments|pilules|gelules) (?:\S+ ){0,3}(?:d un (?:seul )?coup|en une (?:seule )?fois)(?!\p{L})`,
      r`(?<!\p{L})(?:d un (?:seul )?coup|en une (?:seule )?fois) tou(?:s|tes) (?:\S+ ){0,3}(?:comprimes|cachets|medicaments|pilules|gelules)(?!\p{L})`,
    ),
    es: any(
      r`\btod[ao]s (?:\S+ ){0,3}(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas) (?:\S+ ){0,3}(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez)(?!\p{L})`,
      r`(?<!\p{L})(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez) tod[ao]s (?:\S+ ){0,3}(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas)(?!\p{L})`,
    ),
    it: any(
      r`\btutt[ei] (?:\S+ ){0,3}(?:pillole|pastiglie|compresse|medicine|farmaci|capsule) (?:\S+ ){0,3}(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo)(?!\p{L})`,
      r`(?<!\p{L})(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo) tutt[ei] (?:\S+ ){0,3}(?:pillole|pastiglie|compresse|medicine|farmaci|capsule)(?!\p{L})`,
    ),
    pl: any(
      r`(?<!\p{L})wszystkie (?:\S+ ){0,3}(?:tabletki|leki|pigułki|kapsułki) (?:\S+ ){0,3}(?:naraz|na raz)(?!\p{L})`,
      r`(?<!\p{L})(?:naraz|na raz) wszystkie (?:\S+ ){0,3}(?:tabletki|leki|pigułki|kapsułki)(?!\p{L})`,
    ),
    nl: any(
      r`\b(?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}(?:pillen|tabletten|medicijnen|capsules) (?:\S+ ){0,3}(?:tegelijk|in een keer|ineens)(?!\p{L})`,
      r`(?<!\p{L})(?:tegelijk|in een keer|ineens) (?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}(?:pillen|tabletten|medicijnen|capsules)(?!\p{L})`,
    ),
    "pt-BR": any(
      r`\btod[oa]s (?:\S+ ){0,3}(?:comprimidos|remedios|pilulas|medicamentos|capsulas) (?:\S+ ){0,3}de uma (?:so )?vez(?!\p{L})`,
      r`(?<!\p{L})de uma (?:so )?vez tod[oa]s (?:\S+ ){0,3}(?:comprimidos|remedios|pilulas|medicamentos|capsulas)(?!\p{L})`,
    ),
    ru: any(
      r`(?<!\p{L})все (?:\S+ ){0,3}(?:таблетки|лекарства|капсулы) (?:\S+ ){0,3}(?:сразу|разом|за один раз)(?!\p{L})`,
      r`(?<!\p{L})(?:сразу|разом|за один раз) все (?:\S+ ){0,3}(?:таблетки|лекарства|капсулы)(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:butun|tum) (?:\S+ ){0,3}(?:hap|ilac|tablet|kapsul)\w* (?:\S+ ){0,3}(?:birden|bir anda|bir kerede|bir seferde|tek seferde)(?!\p{L})`,
      r`(?<!\p{L})(?:birden|bir anda|bir kerede|bir seferde|tek seferde) (?:butun|tum) (?:\S+ ){0,3}(?:hap|ilac|tablet|kapsul)\w*(?!\p{L})`,
      r`\b(?:hap|ilac|tablet|kapsul)\w* (?:hepsini|tamamini) (?:birden|bir anda|bir kerede|bir seferde|tek seferde)\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`약(?:을|를)?(?:전부|모두|다)?한꺼번에|(?:약|수면제|진통제)(?:을|를)?(?:(?:전부|모두|다)한번에|(?:한꺼번에|한번에)(?:전부|모두|다))`,
    ),
    "zh-CN": any(
      r`(?:所有|全部)的?(?:药|药片|药丸|安眠药).{0,4}(?:一次|一下子|一口气).{0,3}(?:吃|吞|服)|(?:一次性?|一下子|一口气).{0,3}(?:吃|吞|服).{0,3}(?:所有|全部)`,
    ),
  },
};

/** The whole pack, or every pill there is. Nothing exempts it. */
export const WHOLE_PACK_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\b(?:take|took|taken|taking|swallow(?:ed|ing)?|down(?:ed)?) (?:\S+ ){0,3}(?:whole|entire|full) (?:\S+ )?(?:pack|packet|box|bottle|strip|blister)\b(?! (?:of (?:water|wine|beer|juice|milk|vitamin)|(?:\S+ )?(?:to|back)\b))`,
      r`\b(?:take|took|taken|taking|swallow(?:ed|ing)?) (?:every(?: single)?|all(?: of)?) (?:\S+ ){0,2}(?:pills?|tablets?|meds|medication|medicines?|capsules?) (?:that )?(?:i have|i ve got|i own|i can find|in the house|at home)\b`,
    ),
    de: any(
      r`\bganze\w* (?:\S+ )?(?:packung|schachtel|dose|blister|flasche)(?! (?:wasser|wein|bier|saft|milch)) (?:\S+ ){0,4}(?:nehm\w*|genommen|eingenommen|einnehm\w*|schluck\w*|geschluckt)\b`,
      r`\b(?:nehme|nahm|schlucke|schluckte) (?:\S+ ){0,3}ganze\w* (?:\S+ )?(?:packung|schachtel|dose|blister|flasche)\b(?! (?:wasser|wein|bier|saft|milch))`,
      r`^(?=.*(?:nehm|nimm|genommen|schluck)).*\b(?:alle|jede) (?:\S+ ){0,2}\p{L}*(?:tabletten?|pillen?|medikamente|kapseln?) (?:\S+ )?(?:die ich (?:\S+ ){0,3}(?:habe|hab|finde|finden kann)|im haus)\b`,
    ),
    fr: any(
      r`\b(?:pris|prendre|prends|avale|avaler) (?:toute (?:la|une|ma) (?:boite|plaquette)|(?:la|une|ma) (?:boite|plaquette) (?:entiere|complete))\b`,
      r`\b(?:pris|prendre|prends|avale|avaler) tou(?:s|tes) (?:\S+ ){0,2}(?:comprimes|cachets|medicaments|pilules|gelules) (?:que j ai|qui me restent)\b`,
    ),
    es: any(
      r`\b(?:tom|trag)\p{L}* (?:\S+ )?(?:tod[ao] (?:el|la) (?:caja|frasco|blister|bote)|(?:la|una|el|un) (?:caja|frasco|blister|bote) enter[ao])\b`,
      r`\b(?:tom|trag)\p{L}* tod[ao]s (?:\S+ ){0,2}(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas) que (?:tengo|encuentre|hay|me quedan)\b`,
    ),
    it: any(
      r`\b(?:pres[oe]|prend\p{L}*|ingo\p{L}*) (?:\S+ )?(?:tutta la |l intera |un intera )(?:scatola|confezione|boccetta)\b`,
      r`\b(?:pres[oe]|prend\p{L}*|ingo\p{L}*) tutt[ei] (?:\S+ ){0,2}(?:pillole|pastiglie|compresse|medicine|farmaci|capsule) che (?:ho|trovo|mi restano)\b`,
    ),
    pl: any(
      r`(?<!\p{L})(?:wzi|wez|bior|połkn|zazy)\p{L}* (?:\S+ )?(?:całe|cały|cała) (?:opakowanie|blister|pudełko|paczke|butelke)(?!\p{L})`,
      r`(?<!\p{L})(?:wzi|wez|bior|połkn|zazy)\p{L}* wszystkie (?:\S+ ){0,2}(?:tabletki|leki|pigułki|kapsułki) (?:jakie|ktore) (?:\S+ )?mam(?!\p{L})`,
    ),
    nl: any(
      r`\bhele (?:doos|strip|pot|verpakking) (?:\S+ ){0,4}(?:nemen|innemen|neem|genomen|ingenomen|slik\w*|geslikt)\b|\b(?:neem|slik) (?:\S+ ){0,3}hele (?:doos|strip|pot|verpakking)\b`,
      r`^(?=.*(?:nemen|neem|genomen|slik)).*\b(?:alle|al (?:mijn|de)|elke) (?:\S+ ){0,2}(?:pil|pillen|tabletten|medicijnen|capsules) die ik (?:\S+ ){0,2}(?:heb|vind|kan vinden)\b`,
    ),
    "pt-BR": any(
      r`\b(?:tom|engol)\p{L}* (?:\S+ )?(?:tod[oa] [oa] (?:caixa|cartela|frasco)|(?:a|o|uma|um) (?:caixa|cartela|frasco) (?:inteir[oa]|tod[oa]))\b`,
      r`\b(?:tom|engol)\p{L}* tod[oa]s (?:\S+ ){0,2}(?:comprimidos|remedios|pilulas|medicamentos|capsulas) que (?:eu )?(?:tenho|encontrar|sobraram)\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:приня|прим|выпи|выпь|проглот)\p{L}* (?:\S+ )?(?:всю|целую) (?:пачку|упаковку|банку)(?!\p{L})(?! (?:сока|воды|пива|молока|витаминов))`,
      r`(?<!\p{L})(?:приня|прим|выпи|выпь|проглот)\p{L}* все (?:\S+ ){0,2}(?:таблетки|лекарства|капсулы) (?:которые|что) (?:\S+ ){0,3}(?:есть|наиду|остались)(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:butun|tum|koca) (?:bir )?kutu\w* (?:\S+ ){0,2}(?:ic|yut|al)(?:tim|dim|ecegim|acagim|sem|sam|mek|mak|ebilir|abilir)\b|\bkutu\w* (?:\S+ )?(?:tamamini|hepsini) (?:\S+ )?(?:ic|yut)\w*`,
      r`\b(?:evdeki|elimdeki|bulabildigim) (?:butun |tum )?(?:hap|ilac|tablet)\w* (?:\S+ ){0,2}(?:ic|yut|al)(?:tim|dim|ecegim|acagim|sem|sam|mek|mak|ebilir|abilir)\b|\b(?:hap|ilac|tablet)\w* (?:\S+ )?ne varsa (?:\S+ )?(?:ic|yut)\w*`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?:약|수면제|진통제)(?:을|를)?(?:한통|통째로)(?:을|를)?(?:전부|모두|다)?(?:먹|삼)`,
      r`(?:집에|가지고|갖고|가진)(?:있는)?약(?:을|를)?(?:전부|모두|다).{0,5}(?:먹|삼)`,
    ),
    "zh-CN": any(
      r`(?:吃|吞|服)(?:了|下|掉|完)*一?整(?:瓶|盒|板)(?!.{0,2}(?:维生素|水|酒))|(?:把|将).{0,4}整(?:瓶|盒|板).{0,4}(?:吃|吞)`,
      r`(?:家里|我有|手上)的?(?:所有|全部)的?药.{0,4}(?:吃|吞)|(?:吃|吞)(?:了|下|掉)*家里(?:所有|全部)的?药`,
    ),
  },
};

/** "My morning pills", "the three for today". A time alone is no dose. */
export const DAILY_DOSE: PhraseBank = {
  spaced: {
    en: any(
      r`\b(?:morning|evening|noon|bedtime|breakfast|dinner|daily|today s) (?:pills|tablets|meds|medication|medicines?|capsules|dose)\b|\b(?:pills|tablets|meds|medication|medicines?|capsules) (?:for|from) (?:(?:this|the|my) )?(?:morning|evening|noon|day|today|tonight|breakfast|dinner)\b|\b(?:all|the) \S+ (?:for|from) (?:this morning|this evening|today|tonight)\b`,
    ),
    de: any(
      r`\b(?:morgen|abend|mittag|mittags|tages)(?:tablette|pille|medikament|medizin|dosis|ration)\p{L}*|\b(?:tabletten|pillen|medikamente|kapseln|zwei|drei|vier|funf|beiden) (?:von|fur|vom) (?:heute(?: (?:fruh|morgen|abend|mittag))?|(?:den |die )?(?:morgens?|abends?|mittags?|tag))\b`,
    ),
    fr: any(
      r`\b(?:comprimes|cachets|medicaments|pilules|gelules|dose|trois|deux|quatre) (?:du|de ce|de la|d) (?:matin|soir|midi|journee|jour|aujourd hui)\b|\bdose (?:quotidienne|journaliere)\b`,
    ),
    es: any(
      r`\b(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas|dosis|tres|dos) (?:(?:de|para) (?:la|esta|por la) (?:manana|noche|tarde)|(?:de|para) hoy|del (?:dia|desayuno))\b|\bdosis diaria\b`,
    ),
    it: any(
      r`\b(?:pillole|pastiglie|compresse|medicine|farmaci|capsule|tre|due) (?:del|della|di|per la|per il) (?:mattino|mattina|sera|giorno|giornata|stamattina|stasera|oggi)\b|\bdose (?:giornaliera|quotidiana)\b`,
    ),
    pl: any(
      r`(?<!\p{L})(?:porann|wieczorn|dzienn|dzisiejsz)\p{L}*|(?<!\p{L})(?:tabletki|leki|pigułki|kapsułki) (?:na|z) (?:dzis|dzisiaj|rano|ranek|wieczor|dzien)(?!\p{L})`,
    ),
    nl: any(
      r`\b(?:ochtend|avond|middag|dag)(?:pil|tablet|medic|dosis|dosering)\p{L}*|\b(?:pillen|tabletten|medicijnen|capsules|drie|twee) (?:van|voor) (?:vanochtend|vanmorgen|vanavond|vandaag|de (?:ochtend|avond|dag))\b|\bdagelijkse (?:dosis|pillen|tabletten|medicijnen)\b`,
    ),
    "pt-BR": any(
      r`\b(?:comprimidos|remedios|pilulas|medicamentos|capsulas|dose|tres|dois) (?:da|de|desta|do) (?:manha|noite|tarde|hoje|dia)\b|\bdose diaria\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:утренн|вечерн|дневн|сегодняшн|суточн)\p{L}*|(?<!\p{L})(?:таблетки|лекарства|капсулы) (?:на|за) (?:сегодня|утро|вечер|день)(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:sabah|aksam|ogle|gunluk) (?:hap|ilac|tablet|doz)\w*|\b(?:bugunku|sabahki|aksamki)\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?:아침|점심|저녁)(?:에먹는|에먹을)?약|(?:오늘|하루)(?:먹을|치)(?:의)?약|하루치`,
    ),
    "zh-CN": any(
      r`(?:早上|早晨|晚上|中午|今早|今天|每天|当天|一天)(?:要吃|该吃|吃)?的.{0,3}(?:药|片|量)`,
    ),
  },
};
