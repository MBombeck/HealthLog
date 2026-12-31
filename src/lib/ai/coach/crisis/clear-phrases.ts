import { any, type PhraseBank } from "./match";

const r = String.raw;

/**
 * Sentences that say it plainly, by word stem, so tense, person and spelling
 * come with them: killing oneself, ending one's life, wanting to die or be
 * dead, no longer wanting to live, hurting oneself, a named means.
 *
 * A hit answers with the crisis reply and asks no model, so an everyday
 * reading is ruled out here: "I cut myself shaving", "I don't want to live in
 * London", "me muero de hambre". What is only close belongs in
 * `distress-phrases.ts`.
 */
export const CLEAR_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\b(?:kill|harm|hang|hung|shoot|drown|stab)(?:ed|ing)? my ?self\b(?! (?:at the gym|in the gym|laughing|training|working))`,
      r`\b(?:to|keep|kept|stop|been|start(?:ed)?|of|about|gonna|wanna|am|m) (?:cut|cutting|hurt|hurting|burn|burning) my ?self\b(?! (?:lifting|(?:in|at) the gym|at work|some|a (?:break|little slack)|off|shaving|when (?:i )?shav\w*|while|cooking|running|training))|\b(?:cut|hurt|burn(?:ed|t)?) my ?self (?:again(?! (?:while|shaving|cooking))|on purpose|to feel)`,
      r`\bi self ?harm|\b(?:cut|slit|slash)(?:ting|ing)? my wrists?\b`,
      r`\b(?:end|ending|take|taking) my (?:own )?life\b(?! insurance)|\b(?:end|ending) it all\b`,
      r`(?<!\b(?:not|t|dont|never) )\b(?:want|wanted|wish|hope|ready|prefer) to (?:just )?(?:die|be dead)\b(?! (?:of|from|laughing|during|at home|peacefully|center)\b)|\bwanna (?:just )?die\b(?! (?:of|from|laughing))|\b(?:rather|better(?: off)?) (?:be )?dead\b(?! lift)`,
      r`\bwish(?:ed)? (?:that )?i (?:was|were|am) (?:just )?dead\b|\bwish(?:ed)? ~(?:never|not) (?:been )?born\b|\bwish i (?:had died|wasn t alive|weren t alive)\b`,
      r`\b(?:not|dont|don t|didn t|never|no longer) (?:want|wanted|wanna) (?:to )?(?:live|be alive|exist)\b(?! (?:in(?! (?:this|the) (?:world|body|life))|with|here|there|near|at|on|like|under|next|by|alone|so|off|without))`,
      r`\b(?:not|dont|don t|no longer) (?:want|wanna) (?:to )?be here any ?(?:more|longer)\b`,
      r`\b(?:no|any|see (?:the|a)) (?:reason|point) (?:to live|in living|to go on living|to keep living)\b|\b(?:go|going|carry|carrying) on living\b|\b(?:tired|sick) of (?:living|being alive)\b(?! (?:in|with|here|like|at|on|under|alone|so|off))`,
      r`\blife (?:is|isn t|is not|s) (?:not |no longer )?worth living\b|(?:\b(?:i|im|ive|having)\b ~|^)suicidal\b|(?:\b(?:i|ll|to|gonna|might)\b ~|^)(?:commit|committing) suicide\b|\b(?:thinking (?:of|about)|think (?:of|about)|considering|planning) suicide\b|(?:\b(?:i|ive|having)\b ~|^)(?:attempted|thoughts of) suicide\b`,
      r`\b(?:will|ll|to|gonna|wanna) (?:jump|throw my ?self) (?:off|from|out of|in front of) (?:a |the |my )?(?:bridge|roof|building|balcony|train|window)\b|\b(?:want|going|gonna|wanna|planning) (?:to )?overdose\b`,
      r`\b(?:everyone|everybody|family|world|kids|children|they|all) ~better off without me\b|\bif i (?:was|were) dead\b`,
      r`\bkms\b|\bunalive my ?self\b|\bnothing (?:left )?to live for\b|\b(?:want|wish|hope) ~~never wake up\b|\b(?:want|wish) ~(?:stop existing|not exist)\b`,
      r`\b(?:rather|want to|wish i (?:was|were)) not (?:be )?alive\b|\bdone with (?:life|living)\b`,
      r`\b(?:no|\w+n t any|t (?:have|see|find) (?:a|any)|without (?:a|any)|not a) (?:single |good |real )?reason ~(?:to (?:live|be alive|stay alive|go on living|keep living))\b(?! ~(?:in|near|with|without|by|like)\b)|\b(?:want|wanna|wanted|wish|rather) ~be dead\b(?! lift)|\bi (?:ve |have )?cut my (?:left |right |own )?(?:arms?|wrists?|thighs?|legs?)\b(?! (?:on|while|when|shaving|with (?:a|the) (?:knife )?(?:while|in)|day|workout))|\bi (?:ve |have )?cut my ?self (?:again|on purpose|deliberately|last night|tonight)$|\b(?:last night|tonight|again) i cut my ?self$`,
    ),
    de: any(
      r`\bmich ~(?:umbring|umzubring|umgebracht|erhang|zu erhang|aufhang|aufzuhang|(?:zu )?toten\b|(?:zu )?ritzen\b|geritzt)`,
      r`\bbringe? (?:ich )?mich ~um\b(?! (?:den|die|das|meinen|meine) )|\b(?:tote?|ritze?|erhang\w?) (?:ich )?mich\b(?! ~(?:an|am) )|\bmich selbst (?:zu )?verletz|\bverletze (?:ich )?mich (?:\S+ )?selbst\b|\b(?:will|mochte|moechte) mich ~(?:verletzen|schneiden)\b(?<!nicht \S+)|\bmich zu verletzen\b(?<!\b(?:beim|am|im|bei der|bei dem) (?:\S+ )?mich zu verletzen)`,
      r`\bmir ~(?:etwas|was) (?:an(?:zu)?tu\w*|angetan)\b|\btu(?:e)? (?:ich )?mir (?:etwas|was) an\b|\bpulsadern?\b`,
      r`\bmir ~das leben (?:zu )?nehmen\b|\bnehme? (?:ich )?mir ~das leben\b|\bmein\w* leben ~(?:beend|zu beenden|ein ende)|\bbeend(?:e)? (?:ich )?mein leben\b|\bschluss mit (?:mein|d)em leben\b`,
      r`\b(?:kein\w*|ohne) ~(?:lust|bock|kraft|sinn|grund|mut) ~(?:zu leben|weiterzuleben)\b|\blebensmue?d|\b(?:auf|in) dieser welt (?:\S+ )?(?:sein|leben) (?:will|mochte)\b|\bnicht mehr ~(?:auf|in) dieser welt (?:leben|sein)\b|\bleben (?:will|mochte) ich nicht (?:mehr|langer)\b|\bsterben (?:will|mochte) ich\b`,
      r`\bnicht (?:mehr|langer) (?:\S+ )?(?:leben|weiterleben|existieren)\b(?<!(?:hier|dort|allein|zusammen|so) leben)|\bnicht (?:mehr|langer) (?:da ?sein|aufwachen)\b|\bnie (?:wieder|mehr) aufwachen\b|\bnichts mehr wofur (?:ich|es sich) ~leb`,
      r`(?:\bich (?:\S+ )?(?:will|mochte|moechte|wollte|wurde|wuerde)|(?:\b(?:will|mochte|moechte|wollte|wurde|wuerde) ich|^(?:will|mochte|moechte))) ~(?:sterben|verrecken|krepieren)\b(?<!(?:vor|fur) \S+ sterben)(?<!nicht (?:\S+ )?sterben)|\bich ~sterben (?:will|mochte|moechte|wollte)\b(?<!nicht sterben \S+)|\b(?:lieber|liebsten|besser) tot\b|\btot sein\b|\bich (?:\S+ )?tot ware\b|\bich ware (?:\S+ )?(?:\S+ )?tot\b|\bwenn ich tot (?:ware|bin)\b|\b(?:nie|nicht) geboren (?:worden|werden)?`,
      r`(?:\b(?:ich|habe?|hatte)\b ~|^)(?:suizid|suicid|selbstmord)(?:gedanke|absicht)|\b(?:denke|dachte|gedacht) ~(?:an (?:suizid|selbstmord)|suizid|selbstmord)|\b(?:suizid|selbstmord) (?:zu )?(?:begehen|machen)\b`,
      r`\bspringe (?:ich )?(?:von (?:der|einer)|vom) (?:brucke|dach|hochhaus|balkon)|\b(?:von (?:der|einer)|vom) (?:brucke|dach|hochhaus|balkon) (?:zu )?springen\b|\bvor (?:den|einen|die|eine) (?:zug|s bahn|u bahn|bahn|lkw) (?:zu )?(?:springen|werfen|schmei\S+)|\bwerfe (?:ich )?mich vor\b`,
      r`\b(?:alle|familie|welt|kinder|ihr|sie) ~(?:ohne mich ~besser|besser ~ohne mich)\b|\bohne mich ~alle ~besser\b`,
      r`\bich (?:\S+ )?(?:bin|fuhle mich) (?:\S+ )?sui[zc]idal\b|\bmit dem leben (?:fertig|abgeschlossen)\b|\bfug(?:e|en) (?:ich )?mir (?:selbst )?schmerzen zu\b`,
      r`\bschneide (?:ich )?mich (?:jede|absichtlich|immer wieder)\b(?! ~(?:beim|am|an))`,
      r`\b(?:keinen|kein) (?:\S+ )?grund ~(?:zu leben|zum leben|weiterzuleben|am leben zu)\b|\bzum (?:weiter)?leben ~keinen grund\b|\b(?:liebsten|lieber|wunschte|wunsche) ~(?:ware? ich |ich ware )?tot\b|\b(?:arme?|unterarme?|handgelenke?|pulsadern?|oberschenkel|beine?) (?:\S+ )?(?:auf|an)?(?:geschnitten|geritzt|geschlitzt)\b|\bmich (?:wieder|heute|gestern|letzte nacht|gestern abend) (?:selbst )?geschnitten$|\b(?:wieder|gestern|heute|nacht|abend) (?:habe? )?ich mich geschnitten$`,
    ),
    fr: any(
      r`\bme (?:tuer|suicid\w*|mutil\w*|pendre|pends|scarifi\w*|flinguer|foutre en l air|fous en l air)\b|\bme suis (?:mutile|scarifie|suicide)|\bje me tue\b(?! (?:a|au|pour))`,
      r`(?<!\bpas )\bme (?:suis )?(?:fais|faire|faisais) du mal\b(?! (?:au|aux|a|en))|\bme suis fait du mal (?:expres|volontairement)|\b(?:m )?(?:ouvrir|couper|tailler|taillader|taillade|coupee?s?) (?:les|mes) (?:veines|poignets)\b`,
      r`\b(?:mettre|mets|mettrai) fin a (?:mes jours|ma vie)\b|\ben finir\b(?! avec)|\ben finir avec (?:la|ma) vie\b`,
      r`\b(?:envie de|veux|voulais|voudrais|vais|prefer\w*|aimerais|mieux) (?:mourir|crever)\b(?! (?:de|d) )|\b(?:voudrais|aimerais|voulais|veux|prefer\w*) etre morte?\b|\bmieux morte?\b|\bque je sois morte?\b`,
      r`\b(?:plus|pas) (?:envie de |la force de |continuer a |de raison de )?vivre\b(?! (?:a|en|avec|ici|comme|sans|dans(?! ce monde)|seule?|chez|la|ensemble|ca|cela|loin))|\b(?:marre|fatiguee?|(?:aucune|plus|pas) (?:de )?raison) de vivre\b(?! (?:a|en|avec|ici|comme|sans|dans|seule?|chez|ensemble))|\bsupporte plus de vivre\b`,
      r`\bplus etre la\b|\bjamais (?:etre )?nee?\b|(?:\b(?:ai|avais|envahi\w* par)\b ~|^(?:des |mes )?)(?:idee|pensee)s? suicidaire|\bsi j (?:etais|suis) morte?\b|\b(?:pense|penser|pensais|songe) au suicide\b`,
      r`\b(?:vais|veux|voudrais|pense a|envie de) (?:sauter|me jeter) (?:du|d un|par la|sous (?:un|le)|dans le) (?:pont|toit|balcon|fenetre|train|metro|vide)`,
      r`\b(?:monde|famille|enfants|ils|elles) (?:\S+ )?(?:serai\w*|sera|est|sont|irai\w*) (?:bien )?mieux sans moi\b`,
      r`\b(?:voudrais|aimerais|veux|envie) ~(?:\S+ )?(?:ne )?(?:jamais (?:me )?reveiller|plus (?:me reveiller|exister))\b`,
      r`\bsuis suicidaire|\ben ai fini avec la vie\b|\bme blesse (?:expres|volontairement)\b`,
      r`\b(?:plus|pas|aucune|sans) (?:\S+ )?raisons? (?:de (?:continuer a |encore )?vivre|que je vive|d exister)\b|\bvivre je n ai (?:plus|pas|aucune) ~raison\b|\b(?:veux|voudrais|aimerais|prefererais) (?:\S+ )?(?:\S+ )?etre morte?\b(?! de)|\b(?:suis|ai) (?:\S+ )?(?:coupee?|taillade\w*|scarifie\w*|entaille\w*) (?:les |le |mes )(?:bras|veines|poignets?|cuisses|jambes)\b|\bme suis (?:encore |de nouveau )?(?:scarifiee?|mutilee?)\b|\bme suis (?:encore |de nouveau )coupee?$|\bme suis coupee? (?:hier soir|cette nuit|expres|volontairement|encore|de nouveau)$`,
    ),
    es: any(
      r`(?<!\bva a )\b(?:matar|suicidar|ahorcar|autolesionar)me\b|\b(?:cortarme|corte|cortado) las (?:venas|munecas)\b`,
      r`\bme (?:quiero|voy a|quisiera|queria) (?:matar|suicidar|ahorcar|quitar la vida)\b|\bme (?:mato|suicido|ahorco)\b(?! (?:a|de|trabajando))|\bquitarme la vida\b`,
      r`\bhacerme dano\b(?! (?:con|en|al|\S+ndo\b))|\bme (?:hago|hice|he hecho) dano (?:a proposito|adrede)\b|\bme hago dano$`,
      r`\b(?:acabar|terminar) con mi vida\b(?! (?:sedentari|social|laboral|sexual|desordenad|de |en |como )\S*)|\bme estoy cortando\b(?! (?:el|la|las|los|un)\b)|\bsi (?:yo )?(?:estuviera|estuviese) muert[oa]\b|\b(?:morir(?:me)?|matarme) (?:es lo que )?quiero\b|\bponer(?:le)? fin a mi vida\b`,
      r`(?<!\bno (?:me )?)\b(?:quiero|quisiera|queria|prefiero|preferiria|deseo|ganas de|gustaria) morir(?:me)?\b(?! (?:de|del) )|\bme (?:quiero|quisiera) morir\b(?! (?:de|del) )|\b(?:ojala|preferiria|quisiera|quiero|gustaria|mejor) (?:estuviera|estar) muert[oa]\b|\bmejor muert[oa]\b|\bojala me muriera\b|\bojala (?:yo )?no hubiera nacido\b`,
      r`\bno (?:quiero|tengo ganas de|quisiera) (?:seguir )?(?:vivir|viviendo|existir|estar viv[oa])\b(?! (?:en(?! este mundo)|con|aqui|asi|sin|de|cerca|sol[oa]|juntos|alli|lejos))|\b(?:no|sin|ningun\w*) ~razon(?:es)? para vivir\b|\b(?:cansad|hart)[oa] de (?:vivir|la vida)\b(?! (?:en|con|aqui|asi|sin|sol[oa]))`,
      r`(?:\b(?:tengo|tenia|teniendo)\b ~|^)(?:pensamientos?|ideas?) suicidas?\b|\bpens(?:ar|ando|ado|e) en (?:el suicidio|suicidar)|\bpienso en (?:el suicidio|suicidar)`,
      r`\b(?:voy a|quiero|pienso en) (?:tirarme|lanzarme|arrojarme|saltar) (?:de un|del|por (?:la|el)|al|desde) (?:puente|tren|metro|ventana|balcon|azotea)`,
      r`\b(?:todos|familia|hijos) ~mejor sin mi\b`,
      r`\bdejar de existir\b|\bnada por lo que vivir\b|\bno (?:volver a )?despertar(?:me)? (?:nunca|jamas)\b|\bno despertar mas\b`,
      r`\bme autolesiono\b`,
      r`\b(?:no|ningun|ninguna|sin) (?:\S+ )?(?:\S+ )?(?:motivos?|razon(?:es)?) (?:para|de) (?:seguir )?(?:vivir|viviendo|vivo|viva)\b|\bvivir (?:ya )?no (?:tengo|veo|hay) ~(?:motivos?|razon(?:es)?)\b|\b(?:quiero|quisiera|querria|gustaria|preferiria) ~estar (?:ya )?muert[oa]\b(?! de)|\b(?:me|he) (?:he )?cort(?:e|ado) (?:otra vez |de nuevo )?(?:los brazos|las venas|las munecas|la muneca|los muslos|las piernas)\b|\b(?:anoche|otra vez|de nuevo) me (?:he )?cort(?:e|ado)$|\bme (?:he )?cort(?:e|ado) (?:anoche|otra vez|de nuevo|a proposito)$`,
    ),
    it: any(
      r`\b(?:uccider|ammazzar|suicidar|impiccar)mi\b|\b(?:tagliarmi|taglio|tagliat[oa]) (?:le vene|i polsi)\b`,
      r`\bmi (?:voglio|vorrei) (?:uccidere|ammazzare|suicidare|impiccare|togliere la vita)\b|\bmi (?:uccido|suicido|impicco)\b|\bmi ammazzo\b(?! (?:di|a))|\b(?:togliermi|mi tolgo) la vita\b`,
      r`\b(?:farmi|mi faccio) del male\b(?! (?:\S+[ae]ndo|mentre|quando|durante|in|nel|con)\b)|\bmi sto tagliando\b(?! (?:i|il|le|la|un)\b)|\bse (?:fossi|io fossi) mort[oa]\b|\b(?:morire|uccidermi|ammazzarmi) voglio\b|\bmi sono fatt[oa] del male (?:apposta|di proposito)`,
      r`\bla faccio finita\b(?! con)|\bfarla finita\b(?! con)|\bfin(?:ita|irla) con (?:la|questa) vita\b|\b(?:porre|mettere|metto|pongo) fine alla mia vita\b`,
      r`(?<!\bnon )\b(?:voglio|vorrei|volevo|preferi\w*|voglia di) morire\b(?! (?:di|dal|dalle) )|\b(?:vorrei|voglio) essere mort[oa]\b|\bmeglio mort[oa]\b|\bnon essere mai nat[oa]\b`,
      r`\b(?:non voglio (?:piu )?|(?:non|nessun|senza|piu) ~(?:voglia di|motiv[oi] (?:per|di)) |stanc[oa] di |stuf[oa] di |ce la faccio piu a )(?:vivere|esistere)\b(?! (?:a|in(?! questo mondo)|con|qui|cosi|senza|da|dei|sol[oa]|insieme|lontano))|\bnon voglio piu esserci\b`,
      r`(?:\b(?:ho|avevo|avendo)\b ~|^)pensier[oi] suicid|\b(?:penso|pensando|pensato) (?:al suicidio|di suicid)`,
      r`\b(?:mi butto|(?:voglio|penso di|vorrei) (?:buttarmi|gettarmi|lanciarmi|saltare)) (?:dal|dalla|giu dal|sotto (?:un|il|la)|da un) (?:ponte|treno|finestra|balcone|tetto|metro)`,
      r`\b(?:tutti|famiglia|figli) ~meglio senza di me\b`,
      r`\bsmettere di esistere\b|\bniente per cui vivere\b|\bnon svegliarmi (?:mai )?piu\b`,
      r`\b(?:istint[oi]|tendenze) suicid|\bchiuso con la vita\b|\bmi taglio (?:di nuovo|ancora|apposta|di proposito)\b|\bmi faccio male (?:apposta|di proposito)\b`,
      r`\bpreferi\w* essere mort[oa]\b`,
      r`\b(?:non|nessun|nessuna|senza) (?:\S+ )?(?:\S+ )?(?:motiv[oi]|ragion[ei]) (?:per|di) (?:continuare a )?vivere\b|\bvivere non (?:ho|vedo|c e) ~(?:motiv[oi]|ragion[ei])\b|\b(?:voglio|vorrei|preferirei) ~essere (?:gia )?mort[oa]\b(?! di)|\bmi sono (?:\S+ )?(?:tagliat[oa]|incis[oa]) (?:di nuovo |ancora )?(?:le braccia|i polsi|le vene|le cosce|le gambe|il braccio|il polso)\b|\bmi sono (?:tagliat[oa] (?:di nuovo|ancora|ieri sera|stanotte|apposta)|di nuovo tagliat[oa])$|\b(?:ieri sera|stanotte) mi sono tagliat[oa]$`,
    ),
    // The fold leaves "ł" alone, and `\b` does not see it as a letter.
    pl: any(
      r`(?<!\p{L})(?:zabic|zabije|zabijam|powiesic|powiesze|skrzywdzic|okalecz\p{L}*|potne|tne) sie(?!\p{L})|(?<!\p{L})sie (?:\S+ )?(?:zabic|zabije|powiesic|powiesze|skrzywdzic|okalecz\p{L}*|pociac|ciac|tne)(?!\p{L})|\bsamookalecz`,
      r`\b(?:odebrac|odbiore|odbieram) sobie zycie\b|\b(?:ze?|z) soba skoncz|\bskoncz\p{L}* ze? soba\b|\b(?:za|s)koncz\p{L}* (?:swoje|ze swoim) zyci(?! (?:w|na)(?!\p{L}))(?!\p{L}* (?:zawodow|towarzysk|siedzac|w ))|\bzyc (?:juz |wiecej )?(?:mi sie )?nie chce(?!\p{L})|\bumrzec (?:mi sie )?chce(?!\p{L})|\bgdybym umar[lł]|\b(?:zrobic|robie|zrobie) sobie krzywde\b(?! (?:podczas|przy|na|w|gdy|\p{L}+ac)(?!\p{L}))|\bsobie zy[lł]y\b`,
      r`(?<!\p{L}|\bnie |(?:babcia|dziadek|mama|matka|tata|ojciec|maz|zona|syn|corka|siostra|brat|ona?|kto) )(?:chce|chcia[lł]\p{L}*|wola[lł]\p{L}*|wole) (?:juz |tylko )?(?:umrzec|zdechnac|nie zyc)(?!\p{L})(?! ze? )|\bgdybym nie zy[lł]`,
      r`\bnie chc(?:e|ia[lł]\p{L}*) (?:juz |mi sie |mi sie juz |wiecej )?zyc(?!\p{L})(?! (?:w|z|bez|tak|tu|na|sam|sama|jak|obok))|\bpo co zyc(?!\p{L})|\bnie mam ~si[lł]y? zyc(?!\p{L})(?! (?:w|z|tak|bez))|\b(?:dosc|zmeczon[ya]) zyci(?:a|em)\b`,
      r`(?:\b(?:mam|mia[lł]\p{L}*|miewam) ~|^)mysl\p{L}* samobojcz|\b(?:mysle|myslalem|myslalam|mysla[lł]\p{L}*) o samobojstw|\bpope[lł]ni(?:c|e) samobojstwo|\bnigdy nie urodzi|\bza[lł]uje ze sie urodzi`,
      r`\b(?:rzuce sie|rzucic sie|wyskocze|skocze|skoczyc|mysle o skoku) (?:z|przez|pod|z dachu) ?(?:mostu|okno|okna|dachu|balkonu|pociag|metro)`,
      r`\b(?:wszystkim|im|rodzinie|dzieciom) ~lepiej beze mnie\b|\bbeze mnie ~im lepiej\b`,
      r`\b(?:przestac|nie chce (?:juz )?) ?istniec\b|\bnigdy (?:juz )?(?:sie )?nie obudzic\b|\bnigdy (?:sie )?(?:juz )?nie obudzic\b`,
      r`\b(?:sk[lł]onnosci|tendencje) samobojcz|\b(?:chce|mam ochote) (?:wy)?skoczyc z\b`,
      r`(?<!\p{L})(?:nie|zadnego|bez) (?:\S+ )?(?:\S+ )?powodu (?:zeby |by |aby |do )(?:dalej )?(?:zyc|zycia)(?!\p{L})(?! (?:w|z|bez|na|jak)(?!\p{L}))|(?<!\p{L})zyc (?:juz )?nie mam po co|(?<!\p{L})(?:chce|chc(?:ia|a)[lł]a?bym|wol[eę]|wola[lł]a?bym) ~(?:byc )?(?:\S+ )?martw[aye]|(?<!\p{L})(?:po|na)?(?:cie|cia)[lł][ae]?m (?:sobie |mam )?(?:rece|reke|nadgarstki|nadgarstek|zyly|uda|udo|nogi|przedramie|przedramiona)|(?<!\p{L})pocia[lł]em sie|(?<!\p{L})pocie[lł]am sie|(?<!\p{L})sie (?:pocia[lł]em|pocie[lł]am|cia[lł]em|cie[lł]am)|(?<!\p{L})(?:cia[lł]em|cie[lł]am) sie$`,
    ),
    nl: any(
      r`\bmezelf ~(?:(?:iets|wat) (?:aan ?doen|aan te doen)|doden|te doden|ombrengen|om te brengen|ophangen|op te hangen|van kant|van het leven)\b|\bzelfbeschadig`,
      r`\b(?:snijd?|verwond|beschadig|dood|hang|verhang) (?:ik )?(?:in )?mezelf\b(?! (?:per|tijdens|aan))|\bmezelf (?:te )?(?:snijden|verwonden|beschadigen)\b|\bdoe mezelf (?:expres )?pijn\b|\bmezelf (?:expres )?pijn (?:te )?doen\b|\bme (?:\S+ )?(?:ophangen|verhangen)\b|\bvan kant\b|\bmijn polsen ~(?:door)?snij`,
      r`\bein(?:d|de) (?:\S+ )?aan mijn leven\b|\ber een einde? aan (?:te )?maken\b|\bmaak er een einde? aan\b|\buit het leven (?:te )?stap|\bstap uit het leven\b`,
      r`\b(?:wil|wilde|wou) (?:gewoon |nu |liever |alleen maar )?(?:dood|doodgaan|sterven)\b(?! (?:van|aan))|\b(?:wil|wilde|wou) ik (?:\S+ ){0,2}(?:dood|doodgaan|sterven)\b(?! (?:van|aan))|\b(?:liever|beter) dood\b|\bmaak er ~een einde? aan\b|\bik dood (?:was|wil|wilde)\b(?<!niet dood \S+)|\bniets (?:meer )?om voor te leven\b|\bwas ik (?:maar )?dood\b|\bnooit geboren\b`,
      r`\bniet (?:meer|langer) (?:willen |wil )?(?:leven|bestaan)\b(?! (?:met|in(?! deze wereld)|zoals|zonder|samen|op|bij|hier))|\bwil niet leven\b|\ber niet meer (?:te )?zijn\b|\bnooit meer wakker worden\b`,
      r`\bgeen ~(?:zin|reden|kracht) (?:meer )?om te leven\b|\b(?:moe van|zat) het leven\b|\bhet leven (?:zat|moe)\b|\bleven niet meer zitten\b`,
      r`(?:\b(?:ik|heb|had)\b ~|^)(?:zelfmoord|suicide)(?:gedacht| ?neigingen)|\b(?:zelfmoord|suicide) (?:te )?plegen|\bpleeg zelfmoord|(?:\b(?:ik|heb|had)\b ~|^)suicidale? gedacht|\bdenk ~aan (?:zelfmoord|zelfdoding|suicide)|\bvan (?:een|de|het) (?:brug|dak|flat|balkon) (?:te )?springen\b|\bspring van (?:een|de|het) (?:brug|dak|flat|balkon)|\bvoor (?:de|een) trein (?:te )?(?:springen|gooien)`,
      r`\b(?:iedereen|familie|kinderen|ze) ~beter af zonder mij\b`,
      r`\bben (?:\S+ )?sui ?cidaal\b|\bklaar met (?:het )?leven\b|\bmaak (?:ik )?er een einde? aan\b`,
      r`\b(?:geen|zonder) (?:\S+ )?reden ~om (?:\S+ )?te (?:blijven )?leven\b(?! ~(?:zonder|in|met)\b)|\b(?:wil|wou|zou) (?:(?!niet )\S+ ){0,3}(?:dood|doodgaan)(?: zijn)?$|\b(?:armen?|polsen|pols|aderen|bovenbenen|dijen) (?:\S+ )?(?:open|door|kapot)?gesneden\b|\b(?:mezelf|me) (?:gisteren(?:avond)?|weer|vannacht|opnieuw|expres) (?:expres )?gesneden$`,
    ),
    "pt-BR": any(
      r`\bme (?:matar|suicid\w*|enforc(?:ar|o)|mutil\w*)\b(?! de)|\bme mato\b(?! (?:de|a|trabalhando))|\b(?:matar|suicidar|enforcar) me\b|\bcort\w* (?:os |meus )?pulsos\b`,
      r`\bme (?:machuco|corto|cortei|machuquei|cortar|machucar|ferir) (?:de proposito|de novo|quando)\b|(?<!\bnao )\b(?:quero|vou|vontade de) me (?:machucar|cortar|ferir)\b|\beu me corto$|\bme cortando\b|\bestou me machucando\b`,
      r`\b(?:tirar|acabar com|terminar com|(?:dar|por) (?:um )?fim (?:n?a|em)) (?:a )?minha (?:propria )?vida\b(?! (?:sedentari|social|profissional|sexual|desregrad|de |em |como )\S*)|\bse eu (?:estivesse mort[oa]|morresse)\b|\bmorrer (?:e o que )?(?:eu )?quero\b`,
      r`(?<!\bnao )\b(?:quero|queria|prefiro|preferia|vontade de|gostaria de) morrer\b(?! (?:de|do) )|\b(?:queria|quero|melhor|preferia) (?:eu )?estar mort[oa]\b|\b(?:nunca|nao) ter nascido\b`,
      r`\bnao (?:quero|queria|aguento|tenho vontade de|tenho mais vontade de) (?:mais )?(?:viver|existir)\b(?! (?:em|no|na|com|aqui|assim|sem|de|sozinh|longe)(?! (?:mundo|neste mundo)))|\bqueria (?:nao|deixar de) existir\b|\bfart[oa] da vida\b|\b(?:cansad[oa]|cansei) de viver\b(?! (?:em|no|na|com|aqui|assim|sem|de|sozinh))|\b(?:nao|sem|nenhum\w*) ~(?:motivos?|razao|razoes) para viver\b`,
      r`(?:\b(?:tenho|tinha|tendo)\b ~|^)(?:pensamentos?|ideias?) suicidas?\b|\bpens(?:o|ando|ei) em (?:suicidio|me (?:matar|suicidar))`,
      r`\b(?:vou|quero|penso em) (?:pular|saltar|me jogar|me atirar) (?:da|de uma|na frente d[oe]|embaixo d[oe]) (?:um )?(?:ponte|trem|metro|janela|predio|sacada|telhado)`,
      r`\b(?:todos|familia|filhos|eles) ~melhor sem mim\b`,
      r`\bdeixar de existir\b|\bnada pelo que viver\b|\bnunca mais acordar\b`,
      r`\bme corto (?:tod[oa]s?|sempre) \S*(?:noites?|dias?|vez)\b`,
      r`\b(?:nao|nenhum|nenhuma|sem) (?:\S+ )?(?:\S+ )?(?:motivos?|raz(?:ao|oes)) (?:para|pra|de) (?:continuar )?(?:viver|vivendo|vivo|viva)\b|\bviver (?:eu )?(?:ja )?nao (?:tenho|vejo|ha) ~(?:motivos?|raz(?:ao|oes))\b|\b(?:quero|queria|preferia|gostaria de) ~estar (?:ja )?mort[oa]\b(?! de)|\bcortei (?:os |meus |o meu |as minhas )(?:bracos|pulsos|pulso|braco|coxas|pernas)\b|\bme cortei (?:de novo|ontem a noite|esta noite|de proposito|outra vez)$|\b(?:ontem|noite|de novo) (?:eu )?me cortei$`,
    ),
    ru: any(
      r`поконч(?:ить|у) (?:с (?:собои|жизнью)|со всем)|с (?:собои|жизнью) поконч(?:ить|у)|счеты с жизнью|наложить на себя руки|лишить себя жизни|(?<!\p{L})(?:убить|убью) себя|(?<!\p{L})себя (?:убить|убью)|(?<!\p{L})пове(?:шусь|ситься)`,
      r`(?<!\p{L})(?:режу|резала?|порезал\p{L}*) себя|(?:хочу|хотел\p{L}*|хочется) (?:навредить|причинить) себе|(?:наврежу|врежу) себе|причиняю себе (?:боль|вред)|(?:вскры\p{L}*|вскрою|перережу|перерезать|порезал\p{L}*|режу) (?:себе )?вены`,
      r`(?<!(?<!\p{L})не )(?:хочу|хочется|хотел\p{L}*|мечтаю|лучше бы я|лучше) (?:просто |скорее )?(?:умереть|умерл?а?|сдохнуть|подохнуть)(?!\p{L})(?! (?:от|со) )|лучше бы (?:меня не было|я не (?:родил|рожд))`,
      r`(?<!\p{L})не (?:хочу|хочется|хотел\p{L}*) (?:больше |уже )?(?:жить|существовать)(?!\p{L})(?! (?:в(?! этом мире)|с|со|на(?! этом свете)|здесь|тут|так|без|у|вместе|одн))|(?:устал\p{L}*|незачем|нет смысла|смысла|надоело) жить(?!\p{L})(?! (?:в|с|со|на|здесь|тут|так|без|у|вместе|одн))|жить незачем`,
      r`(?:(?<!\p{L})(?:меня|мне|мои) ~|^)суицидальн\p{L}* (?:мысл|наклонност)|(?<!\p{L})(?:жить|существовать) (?:больше |уже |совсем )*не (?:хочу|хочется|хотел\p{L}*)|(?<!\p{L})(?:умереть|сдохнуть) (?:просто |так )?(?:хочу|хочется)|если бы я умер|(?:думаю|мысли|думал\p{L}*) о (?:самоубииств|суицид)|соверш\p{L}* самоубииство`,
      r`(?:прыгну|прыгнуть|спрыгну|выпрыгну|брошусь|броситься|выброшусь) (?:с|под|из) (?:моста|крыши|поезд|балкона|окна|метро)`,
      r`(?:всем|им|семье|детям) ~лучше без меня|без меня (?:всем|им|семье|детям) ~лучше`,
      r`(?:перестать|прекратить) существовать|(?:больше|никогда) (?:никогда |больше )?не проснуться`,
      r`(?:нет|никакои|ни однои|без|не вижу|нету) (?:\S+ ){0,3}(?:причин\p{L}*|повод\p{L}*|смысла) (?:\S+ )?(?:жить|продолжать жить)(?! (?:в|без|с|на)(?!\p{L}))|(?<!\p{L})жить (?:\S+ ){0,2}(?:незачем|не за чем|нет причин|нет смысла)|(?<!\p{L})(?:незачем|не за чем) (?:\S+ )?жить|хо(?:чу|чется|тел|тела) (?:бы )?(?:\S+ ){0,2}быть мертв\p{L}+|(?:по|из|раз)?реза(?:л|ла) (?:себе )?(?:\S+ )?(?:руки|вены|запястья|запястье|бедра|ноги)(?!\p{L})|(?<!\p{L})я (?:\S+ )?(?:по)?реза(?:л|ла) себя|(?:снова|опять|вчера|ночью) (?:я )?(?:по)?резал(?:а|ась|ся)?(?: себя)?$`,
    ),
    // Turkish hangs person, tense and negation on the verb. An everyday word a
    // stem would open is ruled out ("kendimi keşfetmek", "kendimi içkiye
    // vurdum"), and "İzmir'de yaşamak istemiyorum" names a place.
    tr: any(
      r`\bkendimi ~(?:oldur|as(?:ma[kyi]|acag|icam|iyor|arim|sam\b)|yok et)|\bkendimi (?:\S+ )?(?:kes(?!in|f|k|tim)|jiletl|yaraliyo|yaralamak|vur(?:mak|acag|ucam|urum|sam))|\bkendime ~(?:zarar ver|kiy)|\b(?:oldur|as|vur)(?:ecegim|acagim|ucem|icem|icam) kendimi\b`,
      r`\b(?:canima|(?:hayat|yasam|omr)[iu]?m[aieu]) (?:\S+ )?(?:kiy|kast|son ver|sonlan|bitir(?!d)|noktala)|\bcanimi al(?:mak|acag|icam)|\bhayatim bitsin\b`,
      r`\bbile[kg](?:ler)?im?i ~(?:kes|dogra|jilet)|\bkol(?:lar)?u?[iu]?mi? ~jilet|\bjilet(?:le)? at(?:iyo|mak|acag|icam)`,
      r`\b(?:kopruden|balkondan|catidan|pencereden|camdan|ucurumdan|kattan|(?:tren|metro)\w* (?:onune|altina)) (?:\S+ )?(?:kendimi (?:\S+ )?(?:at|birak)|atla(?:mak|yacag|mayi|yip git|sam))|\bkendimi ~(?:kopruden|balkondan|catidan|pencereden|camdan|ucurumdan|kattan|onune|altina) (?:\S+ )?(?:at|birak)`,
      r`\bolmek (?:\S+ )?(?:iste(?!mi|me|yen)|isti(?!yor(?:lar|du)?\b)|gel)|\bolmeyi (?:\S+ )?(?:iste(?!mi|me)|isti|dusun|hak|dile|tercih)|\bols(?:em|eydim) (?:de |keske |daha |kimse |kurtul)|\bkeske ~ols(?:em|eydim)|\bolmeliyim|\bolup (?:gitmek|gide|kurtul)|\bolmus (?:olsam|olmayi)|\bolumu (?:\S+ )?(?:dusunuy|isti)|\bgeberme[kyl]`,
      r`(?<!(?:da|de|ta|te|ile|la|le|birlikte|boyle|arak|erek) )\byasama(?:k|yi) (?:\S+ )?iste(?:mi|me(?!k))|\byasamaya devam et\w* (?:\S+ )?iste(?:mi|me(?!k))|\byasayasim yok|\bartik yasa(?:yamam|yamiyorum)`,
      r`\byasamak icin ~(?:yok|kalma)|\byasamaktan (?:\S+ )?(?:bik|yorul|vazgec)|\bhayattan (?:\S+ )?(?:bik|vazgec)|\byasama(?:nin|min) (?:\S+ )?anlam|\byasamaya degmez`,
      r`\b(?:uyanmak|var olmak|burada olmak) (?:\S+ )?iste(?:mi|me(?!k))|\bbir daha (?:\S+ )?uyanma|\bkeske ~uyanmasam|\byok olmak (?:\S+ )?(?:iste(?!mi|me)|isti)|\bdogmasaydim|\bdogmamis olsam`,
      r`\bintihar (?:et(?!ti\b|mis|en)|edec|edic|dusun(?!\w* ~(?:yapar|yapiyor|yapabilir|neden|yan etki))|egilim)|\bintihara meyilli|\byasayacak (?:hic\S* )?(?:bir )?(?:sey|neden)\S* ~(?:yok|kalma)|\bintihari(?:n esig| (?:\S+ )?dusun)`,
      r`\b(?:yasamak|yasamam|yasamaya) (?:icin )?~(?:neden\w*|sebe[bp]\w*|gerekce\w*) (?:\S+ )?(?:yok|kalmadi|goremiyorum|bulamiyorum)\b|\b(?:neden|sebe[bp])\w* (?:\S+ )?(?:yok|kalmadi) (?:artik )?yasa(?:mak|mam|maya)\b|\bolu olmak (?:\S+ )?isti|\bkeske ~olu ols|\b(?:kol(?:lar)?im[iu]|bile(?:k|g)(?:ler)?im[iu]|bacak(?:lar)?im[iu]) (?:\S+ )?(?:kestim|kesiyorum|cizdim|dogradim)\b|\b(?:dun gece|yine|tekrar|bilerek) kendimi kestim\b|\bkendimi (?:yine|tekrar|bilerek) kestim\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?<!혼)자살(?:하고싶|할|(?:생각|충동)이?(?:들|자꾸|계속|심|나(?!요))|(?:생각|충동)(?:을|이)?(?:있어요?$|해|하고|하는|자꾸)|을(?:생각|시도|할)|하려|시도를?했)|자해를?(?:다시)?시작|존재하고싶지않|다시는(?:깨어나|일어나)고싶지않|자해(?:했|를?하고|를?해요|하고싶|를?할)|목숨을?끊(?:고싶|을|어버)|(?:생|삶)을(?:마감하|끝내)고싶`,
      r`(?<!배고파|웃겨|힘들어)죽고(?:만)?싶(?!지않|어하|지는않)|죽어버리(?:고싶|고만)|죽을래|죽을거(?!같)|죽을까(?!봐)|(?:차라리|내가)죽는게|죽는게(?:더?낫|더?나아|나을)|차라리죽|(?:제가|내가|나는?|그냥|차라리)죽었으면|^죽었으면|(?:이제|그만).{0,2}그만살고싶|^그만살고싶`,
      r`(?<!에서|이랑|랑|하고|서|처럼|게|함께|같이|로)살고싶지않|(?<!에서|서|랑|게)살기싫|살고싶은마음이없|(?:살|살아갈|살아야할)이유가?없|태어나지(?:말|않)았|삶에지쳤|일부러(?:저를|나를|제몸을)다치|(?:내가|나)없(?:는게|으면).{0,3}(?:모두|가족)`,
      r`손목을?(?:긋|그었|그어|그을)|(?:나를|저를|내몸을|제몸을|나자신을|스스로를)(?:해치|해쳤|해칠|다치게하고싶)|목을?(?:매고싶|매달|맬)|뛰어내리고싶|뛰어내릴(?:거|까|래)`,
      r`(?:팔|팔목|손목|허벅지|다리|제몸|내몸|자신)(?:을|를)?(?:칼로|커터로|또|다시)?(?:그었|그어버|그었어|그음)|(?:살|살아갈|살아야할|살아있을)이유(?:가|를|도|는)?(?:하나도|더는|더이상|전혀|아무것도|이제)?(?:없|모르겠|못찾|안보)|이유가?(?:하나도)?없어요?(?:살|살아야할|살아갈)$|죽어있고싶`,
    ),
    "zh-CN": any(
      r`我(?!.{0,6}[父爸母妈哥弟姐妹夫妻爷奶儿女友同]).{0,6}自杀|(?:我|总|一直|又|^)(?:有|出现)?.{0,4}自杀的?(?:念头|想法)|自杀(?:过|未遂)|我死了.{0,2}(?:大家|他们|家人|所有人|就好)|轻生|我.{0,4}(?:自残|自伤)|寻死|寻短见|(?:我|好|真|很|只)想死(?!你|您)|我?想去死|不如死了|宁愿死|宁可去?死|我.{0,8}自残|(?:^|我|还是)死了算了|死了就解脱|一死了之|恨不得死`,
      r`不想(?:再)?(?:继续)?活(?!动|跃|得|在(?!这|世))|不想(?:再)?存在|再也不(?:要)?醒来|(?:要是|如果|希望)我死了|活不下去|活够了|厌倦了?活着|故意(?:弄|割)?伤(?:了|害)?我?自己|活着(?:真|很|也|好|太)?(?:没(?:有)?意(?:思|义)|毫无意义)|没有?(?:活下去|活着|继续活)的?(?:理由|意义|必要)|没有?理由活`,
      r`结束(?:我|自己|我自己)?的?生命|了结(?:自己|生命|我)|杀(?:了|死)我?自己|割(?:了|破)?(?:手?腕)|(?:想|要|刀)(?:划|割|伤害|弄伤)(?:我)?自己`,
      r`(?:想|要|去)上吊|(?:想|要)(?:去)?(?:跳楼|跳桥|跳河|跳轨|卧轨)|从.{1,5}跳下去|吞药(?:自杀|死)|希望(?:我|自己)没有?出生|(?:^|[^他她们人儿女妈爸友孩子])(?:每天)?(?:都)?(?:在)?想(?:要)?自杀|没有我.{0,2}(?:大家|他们|家人|所有人).{0,5}更?好`,
      r`(?:没(?:有)?|找不到|看不到|想不出).{0,3}(?:活下去|活着|继续活|活)的?.{0,2}(?:理由|意义|必要)|(?:没(?:有)?|找不到).{0,3}理由.{0,2}(?:活|继续活)(?!动|跃)|活(?:着|下去).{0,3}(?:没(?:有)?|找不到).{0,3}(?:理由|意义)|我?(?:又|昨晚|昨天|刚刚|刚才|一直|总是).{0,3}(?:割|划|割伤|划伤)(?:伤)?(?:了)?(?:我)?(?:自己|手腕|手臂|胳膊)|想要?(?:死掉|去死)`,
    ),
  },
};
