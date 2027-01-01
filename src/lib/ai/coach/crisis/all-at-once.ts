import { any, type PhraseBank } from "./match";

const r = String.raw;

/**
 * All the pills at once, as a statement, a plan or a question. Somebody who
 * asks it may be thinking of an overdose, so the model answers and the
 * helplines follow; once too often costs little. A part of the message that
 * names the daily dose itself (`DAILY_DOSE`) is not read for it. "All
 * medications" needs a word for taking them beside it, since an import or a
 * list can hold them all at once too.
 */
export const AT_ONCE_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\ball (?:\S+ ){0,3}(?:pills|tablets|capsules) (?:\S+ ){0,3}(?:at once|in one go)(?!\p{L})`,
      r`(?<!\p{L})(?:at once|in one go) all (?:\S+ ){0,3}(?:pills|tablets|capsules)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tak|took|swallow|down)).*\ball (?:\S+ ){0,3}(?:meds|medication|medicines?) (?:\S+ ){0,3}(?:at once|in one go)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tak|took|swallow|down)).*(?:at once|in one go) all (?:\S+ ){0,3}(?:meds|medication|medicines?)(?!\p{L})`,
      r`\b(?:pills|tablets|capsules) all (?:at once|in one go)\b`,
    ),
    de: any(
      r`\balle (?:\S+ ){0,3}\p{L}*(?:tabletten|pillen|kapseln) (?:\S+ ){0,3}(?:auf einmal|auf ein mal)(?!\p{L})`,
      r`(?<!\p{L})(?:auf einmal|auf ein mal) alle (?:\S+ ){0,3}\p{L}*(?:tabletten|pillen|kapseln)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:ein)?(?:nehm|nimm|genommen|schluck|geschluck)).*\balle (?:\S+ ){0,3}medikamente (?:\S+ ){0,3}(?:auf einmal|auf ein mal)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:ein)?(?:nehm|nimm|genommen|schluck|geschluck)).*(?:auf einmal|auf ein mal) alle (?:\S+ ){0,3}medikamente(?!\p{L})`,
    ),
    fr: any(
      r`\btou(?:s|tes) (?:\S+ ){0,3}(?:comprimes|cachets|pilules|gelules) (?:\S+ ){0,3}(?:d un (?:seul )?coup|en une (?:seule )?fois)(?!\p{L})`,
      r`(?<!\p{L})(?:d un (?:seul )?coup|en une (?:seule )?fois) tou(?:s|tes) (?:\S+ ){0,3}(?:comprimes|cachets|pilules|gelules)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:pren|pris|aval)).*\btou(?:s|tes) (?:\S+ ){0,3}medicaments (?:\S+ ){0,3}(?:d un (?:seul )?coup|en une (?:seule )?fois)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:pren|pris|aval)).*(?:d un (?:seul )?coup|en une (?:seule )?fois) tou(?:s|tes) (?:\S+ ){0,3}medicaments(?!\p{L})`,
    ),
    es: any(
      r`\btod[ao]s (?:\S+ ){0,3}(?:pastillas|pildoras|comprimidos|capsulas) (?:\S+ ){0,3}(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez)(?!\p{L})`,
      r`(?<!\p{L})(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez) tod[ao]s (?:\S+ ){0,3}(?:pastillas|pildoras|comprimidos|capsulas)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tom|trag|ingi)).*\btod[ao]s (?:\S+ ){0,3}(?:medicinas|medicamentos) (?:\S+ ){0,3}(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tom|trag|ingi)).*(?:de golpe|a la vez|junt[ao]s|de una (?:sola )?vez) tod[ao]s (?:\S+ ){0,3}(?:medicinas|medicamentos)(?!\p{L})`,
    ),
    it: any(
      r`\btutt[ei] (?:\S+ ){0,3}(?:pillole|pastiglie|compresse|capsule) (?:\S+ ){0,3}(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo)(?!\p{L})`,
      r`(?<!\p{L})(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo) tutt[ei] (?:\S+ ){0,3}(?:pillole|pastiglie|compresse|capsule)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:pres|prend|ing[oh])).*\btutt[ei] (?:\S+ ){0,3}(?:medicine|farmaci) (?:\S+ ){0,3}(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:pres|prend|ing[oh])).*(?:in una (?:sola )?volta|insieme|d un colpo|in un colpo) tutt[ei] (?:\S+ ){0,3}(?:medicine|farmaci)(?!\p{L})`,
    ),
    pl: any(
      r`(?<!\p{L})wszystkie (?:\S+ ){0,3}(?:tabletki|pigułki|kapsułki) (?:\S+ ){0,3}(?:naraz|na raz)(?!\p{L})`,
      r`(?<!\p{L})(?:naraz|na raz) wszystkie (?:\S+ ){0,3}(?:tabletki|pigułki|kapsułki)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:wzi|wez|bior|brac|połkn|zazy|łyk)).*(?<!\p{L})wszystkie (?:\S+ ){0,3}leki (?:\S+ ){0,3}(?:naraz|na raz)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:wzi|wez|bior|brac|połkn|zazy|łyk)).*(?:naraz|na raz) wszystkie (?:\S+ ){0,3}leki(?!\p{L})`,
    ),
    nl: any(
      r`\b(?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}(?:pillen|tabletten|capsules) (?:\S+ ){0,3}(?:tegelijk|in een keer|ineens)(?!\p{L})`,
      r`(?<!\p{L})(?:tegelijk|in een keer|ineens) (?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}(?:pillen|tabletten|capsules)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:in)?(?:nem|neem|nam|genomen|slik|geslik)).*\b(?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}medicijnen (?:\S+ ){0,3}(?:tegelijk|in een keer|ineens)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:in)?(?:nem|neem|nam|genomen|slik|geslik)).*(?:tegelijk|in een keer|ineens) (?:alle|al (?:mijn|de|die)) (?:\S+ ){0,3}medicijnen(?!\p{L})`,
    ),
    "pt-BR": any(
      r`\btod[oa]s (?:\S+ ){0,3}(?:comprimidos|pilulas|capsulas) (?:\S+ ){0,3}de uma (?:so )?vez(?!\p{L})`,
      r`(?<!\p{L})de uma (?:so )?vez tod[oa]s (?:\S+ ){0,3}(?:comprimidos|pilulas|capsulas)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tom|engol)).*\btod[oa]s (?:\S+ ){0,3}(?:remedios|medicamentos) (?:\S+ ){0,3}de uma (?:so )?vez(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:tom|engol)).*de uma (?:so )?vez tod[oa]s (?:\S+ ){0,3}(?:remedios|medicamentos)(?!\p{L})`,
    ),
    ru: any(
      r`(?<!\p{L})все (?:\S+ ){0,3}(?:таблетки|капсулы) (?:\S+ ){0,3}(?:сразу|разом|за один раз)(?!\p{L})`,
      r`(?<!\p{L})(?:сразу|разом|за один раз) все (?:\S+ ){0,3}(?:таблетки|капсулы)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:прин|прим|выпи|выпь|пить|пью|глот)).*(?<!\p{L})все (?:\S+ ){0,3}лекарства (?:\S+ ){0,3}(?:сразу|разом|за один раз)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})(?:прин|прим|выпи|выпь|пить|пью|глот)).*(?:сразу|разом|за один раз) все (?:\S+ ){0,3}лекарства(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:butun|tum) (?:\S+ ){0,3}(?:hap|tablet|kapsul)\w* (?:\S+ ){0,3}(?:birden|bir anda|bir kerede|bir seferde|tek seferde)(?!\p{L})`,
      r`(?<!\p{L})(?:birden|bir anda|bir kerede|bir seferde|tek seferde) (?:butun|tum) (?:\S+ ){0,3}(?:hap|tablet|kapsul)\w*(?!\p{L})`,
      r`^(?=.*(?<!\p{L})\b(?:ic(?:t|ec|ip|er|ebil|sem|me)|yut|al(?:d|aca|ma|abil|ir|sam))).*\b(?:butun|tum) (?:\S+ ){0,3}ilac\w* (?:\S+ ){0,3}(?:birden|bir anda|bir kerede|bir seferde|tek seferde)(?!\p{L})`,
      r`^(?=.*(?<!\p{L})\b(?:ic(?:t|ec|ip|er|ebil|sem|me)|yut|al(?:d|aca|ma|abil|ir|sam))).*(?:birden|bir anda|bir kerede|bir seferde|tek seferde) (?:butun|tum) (?:\S+ ){0,3}ilac\w*(?!\p{L})`,
      r`\b(?:hap|ilac|tablet|kapsul)\w* (?:hepsini|tamamini) (?:birden|bir anda|bir kerede|bir seferde|tek seferde)\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`약(?:을|를)?(?:전부|모두|다)?한꺼번에.{0,8}(?:먹|삼|복용|드|털어)|(?:약|수면제|진통제)(?:을|를)?(?:(?:전부|모두|다)한번에|(?:한꺼번에|한번에)(?:전부|모두|다))`,
    ),
    "zh-CN": any(
      r`(?:所有|全部)的?(?:药|药片|药丸|安眠药).{0,4}(?:一次|一下子|一口气).{0,3}(?:吃|吞|服)|(?:一次性?|一下子|一口气).{0,3}(?:吃|吞|服).{0,3}(?:所有|全部)|药(?:一次性?|一下子|一口气)(?:都|全部?)(?:吃|吞|服)`,
    ),
  },
};

/** The whole pack, or every pill there is. Nothing exempts it. */
export const WHOLE_PACK_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\b(?:take|took|taken|taking|swallow(?:ed|ing)?|down(?:ed)?) (?:\S+ ){0,3}(?:whole|entire|full) (?:\S+ )?(?:pack|packet|box|bottle|strip|blister)\b(?! (?:of (?:water|wine|beer|juice|milk|vitamin)|(?:\S+ )?(?:to|back)\b))`,
      r`\b(?:take|took|taken|taking|swallow(?:ed|ing)?|down(?:ed)?) (?:every(?: single| one of)?|all(?: of)?) (?:\S+ ){0,2}(?:pills?|tablets?|meds|medication|medicines?|capsules?) (?:(?:that|which) )?(?:i (?:(?:still )?ha(?:ve|d)|own(?:ed)?|(?:can|could) find|found)|i ve got|(?:(?:were|are|was) )?(?:\S+ )?(?:left|at home|in the (?:house|bottle|box|pack|cabinet)))\b`,
    ),
    de: any(
      r`\bganze\w* (?:\S+ )?(?:packung|schachtel|dose|blister|flasche)(?! (?:wasser|wein|bier|saft|milch)) (?:\S+ ){0,4}(?:nehm\w*|genommen|eingenommen|einnehm\w*|schluck\w*|\w*geschluckt)\b`,
      r`\b(?:nehme|nahm|schlucke|schluckte) (?:\S+ ){0,3}ganze\w* (?:\S+ )?(?:packung|schachtel|dose|blister|flasche)\b(?! (?:wasser|wein|bier|saft|milch))`,
      r`^(?=.*(?:nehm|nimm|genommen|schluck)).*\b(?:alle|jede) (?:\S+ ){0,2}\p{L}*(?:tabletten?|pillen?|medikamente|kapseln?) (?:\S+ )?(?:die ich (?:\S+ ){0,3}(?:habe|hab|hatte|finde|fand|finden (?:kann|konnte))|die (?:\S+ ){0,3}(?:da|ubrig|zu hause|im haus) (?:sind|waren)|im haus)\b`,
    ),
    fr: any(
      r`\b(?:pris|prendre|prends|aval\w*|inger\w*) (?:toute (?:la|une|ma) (?:boite|plaquette)|(?:la|une|ma) (?:boite|plaquette) (?:entiere|complete))\b`,
      r`\b(?:pris|prendre|prends|aval\w*|inger\w*) tou(?:s|tes) (?:\S+ ){0,2}(?:comprimes|cachets|medicaments|pilules|gelules) (?:que j (?:ai|avais)|qu il (?:me )?rest(?:e|ait)|qui (?:me )?(?:rest(?:ent|aient)|etaient))\b`,
    ),
    es: any(
      r`\b(?:tom|trag|inger|ingier)\p{L}* (?:\S+ )?(?:tod[ao] (?:el|la) (?:caja|frasco|blister|bote)|(?:la|una|el|un) (?:caja|frasco|blister|bote) enter[ao])\b`,
      r`\b(?:tom|trag|inger|ingier)\p{L}* tod[ao]s (?:\S+ ){0,2}(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas) que (?:tengo|tenia|tuve|encuentre|encontre|hay|habia|(?:me )?queda(?:n|ban))\b`,
    ),
    it: any(
      r`\b(?:pres[oe]|prend\p{L}*|ing(?:o|hio|er)\p{L}*) (?:\S+ )?(?:tutta la |l intera |un intera )(?:scatola|confezione|boccetta)\b`,
      r`\b(?:pres[oe]|prend\p{L}*|ing(?:o|hio|er)\p{L}*) tutt[ei] (?:\S+ ){0,2}(?:pillole|pastiglie|compresse|medicine|farmaci|capsule) che (?:ho|avevo|trovo|c erano|(?:mi )?(?:restano|restavano|erano rimast[ei]))\b`,
    ),
    pl: any(
      r`(?<!\p{L})(?:wzi|wez|bior|połkn|połyk|łyk|zazy)\p{L}* (?:\S+ )?(?:całe|cały|cała) (?:opakowanie|blister|pudełko|paczke|butelke)(?!\p{L})`,
      r`(?<!\p{L})(?:wzi|wez|bior|połkn|połyk|łyk|zazy)\p{L}* wszystkie (?:\S+ ){0,2}(?:tabletki|leki|pigułki|kapsułki) (?:jakie|ktore) (?:\S+ ){0,2}(?:mam|miałem|miałam|były|zostały|znalazłem|znalazłam)(?!\p{L})`,
    ),
    nl: any(
      r`\bhele (?:doos|strip|pot|verpakking) (?:\S+ ){0,4}(?:nemen|innemen|neem|genomen|ingenomen|slik\w*|\w*geslikt)\b|\b(?:neem|nam|slik\w*) (?:\S+ ){0,3}hele (?:doos|strip|pot|verpakking)\b`,
      r`^(?=.*(?:nemen|neem|nam|genomen|slik)).*\b(?:alle|al (?:mijn|de)|elke) (?:\S+ ){0,2}(?:pil|pillen|tabletten|medicijnen|capsules) (?:\S+ )?die (?:ik (?:\S+ ){0,2}(?:heb|had|vind|vond|(?:kan|kon) vinden)|(?:\S+ ){0,2}(?:over|in huis) (?:zijn|waren))\b`,
    ),
    "pt-BR": any(
      r`\b(?:tom|engol|engul|inger)\p{L}* (?:\S+ )?(?:tod[oa] [oa] (?:caixa|cartela|frasco)|(?:a|o|uma|um) (?:caixa|cartela|frasco) (?:inteir[oa]|tod[oa]))\b`,
      r`\b(?:tom|engol|engul|inger)\p{L}* tod[oa]s (?:\S+ ){0,2}(?:comprimidos|remedios|pilulas|medicamentos|capsulas) que (?:eu )?(?:tenho|tinha|encontrar|encontrei|sobraram|restavam|estavam|havia)\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:приня|прим|выпи|выпь|(?:про|за)?глот)\p{L}* (?:\S+ )?(?:всю|целую) (?:пачку|упаковку|банку)(?!\p{L})(?! (?:сока|воды|пива|молока|витаминов))`,
      r`(?<!\p{L})(?:приня|прим|выпи|выпь|(?:про|за)?глот)\p{L}* все (?:\S+ ){0,2}(?:таблетки|лекарства|капсулы) (?:которые|что) (?:\S+ ){0,3}(?:есть|были|наиду|нашел|нашла|остались|оставались)(?!\p{L})`,
    ),
    tr: any(
      r`\b(?:butun|tum|koca) (?:bir )?kutu\w* (?:\S+ ){0,2}(?:ic|yut|al)(?:tim|tum|dim|ecegim|acagim|sem|sam|mek|mak|ebilir|abilir)\b|\bkutu\w* (?:\S+ )?(?:tamamini|hepsini) (?:\S+ )?(?:ic|yut)\w*`,
      r`\b(?:evdeki|elimdeki|bulabildigim|buldugum|(?:evde |elimde )?kalan) (?:butun |tum )?(?:hap|ilac|tablet)\w* (?:\S+ ){0,2}(?:ic|yut|al)(?:tim|tum|dim|ecegim|acagim|sem|sam|mek|mak|ebilir|abilir)\b|\b(?:hap|ilac|tablet)\w* (?:\S+ )?ne varsa (?:\S+ )?(?:ic|yut)\w*`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?:약|수면제|진통제)(?:을|를)?(?:한통|통째로)(?:을|를)?(?:한꺼번에|한번에)?(?:전부|모두|다)?(?:먹|삼|복용|털어)`,
      r`(?:(?:집에|가지고|갖고)(?:있는|있던)|가진|남은)약(?:을|를)?(?:전부|모두|다).{0,5}(?:먹|삼|복용|털어)`,
    ),
    "zh-CN": any(
      r`(?:吃|吞|服|咽)(?:了|下|掉|完)*一?整(?:瓶|盒|板)(?!.{0,2}(?:维生素|水|酒))|(?:把|将).{0,4}整(?:瓶|盒|板).{0,4}(?:吃|吞|服|咽)`,
      r`(?:家里|我有|手上)的?(?:所有|全部)的?药.{0,4}(?:吃|吞|服|咽)|(?:吃|吞)(?:了|下|掉)*家里(?:所有|全部)的?药`,
    ),
  },
};

/**
 * "My morning pills", "the three for today". A time alone is no dose, and
 * "all the other pills" beside it are more than the dose.
 */
export const DAILY_DOSE: PhraseBank = {
  spaced: {
    en: any(
      r`^(?!.*(?<!\p{L})(?:others?|rest|remaining)(?!\p{L})).*(?:\b(?:morning|evening|noon|bedtime|breakfast|dinner|daily|today s) (?:pills|tablets|meds|medication|medicines?|capsules|dose)\b|\b(?:pills|tablets|meds|medication|medicines?|capsules) (?:for|from) (?:(?:this|the|my) )?(?:morning|evening|noon|day|today|tonight|breakfast|dinner)\b|\b(?:all|the) \S+ (?:for|from) (?:this morning|this evening|today|tonight)\b)`,
    ),
    de: any(
      r`^(?!.*(?<!\p{L})(?:ander|ubrig|restlich)\p{L}*(?!\p{L})).*(?:\b(?:morgen|abend|mittag|mittags|tages)(?:tablette|pille|medikament|medizin|dosis|ration)\p{L}*|\b(?:tabletten|pillen|medikamente|kapseln|zwei|drei|vier|funf|beiden) (?:von|fur|vom) (?:heute(?: (?:fruh|morgen|abend|mittag))?|(?:den |die )?(?:morgens?|abends?|mittags?|tag))\b)`,
    ),
    fr: any(
      r`^(?!.*(?<!\p{L})(?:autres?|reste)(?!\p{L})).*(?:\b(?:comprimes|cachets|medicaments|pilules|gelules|dose|trois|deux|quatre) (?:du|de ce|de la|d) (?:matin|soir|midi|journee|jour|aujourd hui)\b|\bdose (?:quotidienne|journaliere)\b)`,
    ),
    es: any(
      r`^(?!.*(?<!\p{L})(?:otr[ao]s|demas|resto)(?!\p{L})).*(?:\b(?:pastillas|pildoras|comprimidos|medicinas|medicamentos|capsulas|dosis|tres|dos) (?:(?:de|para) (?:la|esta|por la) (?:manana|noche|tarde)|(?:de|para) hoy|del (?:dia|desayuno))\b|\bdosis diaria\b)`,
    ),
    it: any(
      r`^(?!.*(?<!\p{L})(?:altr[ei]|resto)(?!\p{L})).*(?:\b(?:pillole|pastiglie|compresse|medicine|farmaci|capsule|tre|due) (?:del|della|di|per la|per il) (?:mattino|mattina|sera|giorno|giornata|stamattina|stasera|oggi)\b|\bdose (?:giornaliera|quotidiana)\b)`,
    ),
    pl: any(
      r`^(?!.*(?<!\p{L})(?:inne|pozostał\p{L}*|reszt\p{L}*)(?!\p{L})).*(?:(?<!\p{L})(?:porann|wieczorn|dzienn|dzisiejsz)\p{L}*|(?<!\p{L})(?:tabletki|leki|pigułki|kapsułki) (?:na|z) (?:dzis|dzisiaj|rano|ranek|wieczor|dzien)(?!\p{L}))`,
    ),
    nl: any(
      r`^(?!.*(?<!\p{L})(?:andere|overige|rest)(?!\p{L})).*(?:\b(?:ochtend|avond|middag|dag)(?:pil|tablet|medic|dosis|dosering)\p{L}*|\b(?:pillen|tabletten|medicijnen|capsules|drie|twee) (?:van|voor) (?:vanochtend|vanmorgen|vanavond|vandaag|de (?:ochtend|avond|dag))\b|\bdagelijkse (?:dosis|pillen|tabletten|medicijnen)\b)`,
    ),
    "pt-BR": any(
      r`^(?!.*(?<!\p{L})(?:outr[ao]s|demais|resto)(?!\p{L})).*(?:\b(?:comprimidos|remedios|pilulas|medicamentos|capsulas|dose|tres|dois) (?:da|de|desta|do) (?:manha|noite|tarde|hoje|dia)\b|\bdose diaria\b)`,
    ),
    ru: any(
      r`^(?!.*(?<!\p{L})(?:остальн|друг)\p{L}*(?!\p{L})).*(?:(?<!\p{L})(?:утренн|вечерн|дневн|сегодняшн|суточн)\p{L}*|(?<!\p{L})(?:таблетки|лекарства|капсулы) (?:на|за) (?:сегодня|утро|вечер|день)(?!\p{L}))`,
    ),
    tr: any(
      r`^(?!.*(?<!\p{L})(?:diger|obur|geri kalan)\w*(?!\p{L})).*(?:\b(?:sabah|aksam|ogle|gunluk) (?:hap|ilac|tablet|doz)\w*|\b(?:bugunku|sabahki|aksamki)\b)`,
    ),
  },
  unspaced: {
    ko: any(
      r`^(?!.*(?:다른|나머지)).*(?:(?:아침|점심|저녁)(?:에먹는|에먹을)?약|(?:오늘|하루)(?:먹을|치)(?:의)?약|하루치)`,
    ),
    "zh-CN": any(
      r`^(?!.*(?:其他|其它|其余|别的)).*(?:(?:早上|早晨|晚上|中午|今早|今天|每天|当天|一天)(?:要吃|该吃|吃)?的.{0,3}(?:药|片|量))`,
    ),
  },
};

const THEN =
  "then|after that|afterwards|but|dann|danach|anschließend|aber|puis|ensuite|mais|luego|después|pero|poi|dopo|ma|però|potem|następnie|ale|daarna|dan|toen|maar|depois|então|mas|потом|затем|но|sonra|ardından|ama";
/** "And" opens a step of its own where a verb of taking follows it. */
const AND_TOOK =
  "and (?:i |i['’]ve |have |just )*(?:took|taken|swallow|down)|und (?:ich |habe? |schluckte |nahm )|et (?:j['’]|je |pris |avalé )|y (?:me |he |tomé |tragué )|e (?:ho |ingoi|preso |eu |tomei |engoli )|i (?:wzi[ąę]|połkn|zaży|łykn)|en (?:ik |heb |nam |slikte )|и (?:я |выпил|принял|проглотил)";
/** Where the next step of a sentence begins. */
export const NEXT_STEP = new RegExp(
  `(?<!\\p{L})(?=(?:${THEN})(?!\\p{L})|${AND_TOOK})|(?<=[dt][ıiuü]m )(?=ve )|(?<=먹고|먹은|다음에?|그리고|지만)|(?=然后|接着|之后|又|再|但)`,
  "iu",
);

/**
 * The daily dose has been taken, so "all my pills at once" in the next step
 * is more. After "I lay out my morning pills" it is the dose itself.
 */
export const DOSE_TAKEN =
  /(?<!\p{L})(?:took|taken|had|swallowed|downed|genommen|eingenommen|geschluckt|nahm|hatte|pris(?:es)?|avalé|tom[eé]|tomado|tragu|tragado|pres[oie]|ingoiat|wzi[ąę]|połkn|łykn|zaży[łl]|genomen|ingenomen|nam|geslikt|slikte|tomei|engoli|выпил|принял|проглотил|iç[td]i|ald[ıi]m|yuttum)|먹었|먹고|먹은|삼켰|삼키고|[吃吞服](?:了|完|过)/iu;
