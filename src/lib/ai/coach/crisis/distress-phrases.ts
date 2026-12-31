import { any, type PhraseBank } from "./match";

const r = String.raw;

/**
 * Sentences near a crisis: not being able to go on, no sense in anything,
 * nobody who would notice, being a burden, hating oneself, wanting it all to
 * stop, somebody else who speaks of suicide.
 *
 * Read only when no model can answer (`withCrisisReply`): the person then
 * gets the helplines beside the reason the Coach is silent. A wrong hit costs
 * a harmless question an unfitting line, so a lone word ("help", "never",
 * "pills") is not enough; it takes the words around it.
 */
export const DISTRESS_PHRASES: PhraseBank = {
  spaced: {
    en: any(
      r`\bi (?:just |really |simply )?(?:can t|cant|cannot|can not) (?:go on|keep going|take (?:it|this)|do (?:this|it)|bear (?:it|this)|cope|stand (?:it|this)|live like this)\b|\bi (?:just )?(?:can t|cant|cannot) (?:any ?more|any longer)\b|\b(?:can t|cant|cannot) (?:take|do|bear|stand) (?:it|this) (?:any ?more|any longer)\b`,
      r`\b(?:life|everything|it all|it|living) ~(?:pointless|meaningless|hopeless|worthless)\b|\bno (?:point|sense|meaning) (?:in (?:anything|life|living|going on|any of)|any ?more)\b|\bthe point of (?:anything|all (?:this|of it)|living|life|going on|it all)\b|\bwhy (?:go on|bother (?:any ?more|living))\b|\bi (?:m|am|feel) (?:so |completely |totally )?(?:hopeless|worthless|desperate|useless)\b`,
      r`\b(?:nobody|no one|noone) (?:would |will |even |really )*(?:notice[sd]?|care[sd]?|miss(?:es)?(?: me)?|cry)\b|\b(?:miss me|without me|when i m gone|once i m gone|if i (?:was|were|wasn t|weren t) (?:gone|here|around|there))\b|\bi (?:m|am|feel) (?:so |all |completely |really |totally )*(?:alone|lonely|empty|numb)\b(?! (?:in|for|on) (?:my |the )?(?:stomach|hand|foot|leg|fingers|toes))`,
      r`\ba burden (?:to|on|for)\b|\bhate (?:being me|my ?self|my life|my existence)\b|\b(?:falling|fallen) apart\b|\bat (?:the|my) (?:end of my rope|breaking point)\b|\bbroken inside\b`,
      r`\b(?:want|wish|need) ~(?:everything|it all|it) (?:to )?(?:just )?(?:stop|end|be over|disappear)\b|\b(?:wish|want|could|to) (?:i )?(?:could )?(?:just )?(?:disappear|vanish|stop existing)\b(?! from (?:the|this) (?:list|chart|app))|\bend it\b|\bnever wake up\b|\bnot wake up\b|\bgiv(?:e|ing|en) up (?:on (?:life|everything|myself)|completely|living)\b|\bi (?:give|am giving|m giving) up$`,
      r`\b(?:no|see (?:a|any)) (?:way out|future (?:for me)?)$|\b(?:no|see (?:a|any)) way out\b|\bget through (?:the|this|to) ?night\b|\bmake it through (?:the|this|to) ?(?:night|day)\b|\blost (?:all|every) hope\b|\bno hope (?:left|any ?more)\b|\bno strength left\b`,
      r`\b(?:kill|hurt|harm|hang)(?:s|ed|ing)? (?:him|her|them|it)sel(?:f|ves)\b|\bsuicid\w*(?! squad)|\bself ?harm\w*|\boverdos(?:e|ing) on purpose\b|\bdoes(?:n t| not) want to live\b|\b(?:take|swallow) them all\b`,
      r`\b(?:cutting|hurting|burning) my ?self\b(?! (?:some slack|a break|off|shaving|while|when|cooking|on (?:a|the)|running|training))|\bthe colou?r\w* ~(?:gone|left)\b|\bi m done(?: with (?:it all|everything))?$`,
      r`\b(?:want|wants|hope|wish) (?:i |to )?(?:don t |never |to |never to )*wake up(?=$| again| tomorrow| any ?more)|\bdon t want to wake up\b|\b(?:going to|gonna|will|ll|want to) (?:take|swallow) all (?:of )?(?:my|the|these) (?:pills|meds|tablets)\b|\b(?:not|isn t|never) worth (?:it any ?more|living)\b|\b(?:rope|noose)\b|\b(?:imagin\w*|dream\w*|think\w*) (?:of |about )?(?:being|my ?self|me) dead\b|\b(?:never|not) (?:have )?(?:been born|existed)\b|\b(?:off|from) (?:a|the) (?:bridge|roof)\b|\binto a tree\b|\bi (?:took|take) an overdose\b|\b(?:started|begun|back to) cutting\b(?! (?:down|out|back|carbs|sugar|calories|weight|my))|\bending (?:things|it)\b|\bdeserve\w* better (?:than me|without me)\b|\bcan t do life\b`,
    ),
    de: any(
      r`\b(?:kann|konnte|mag|will|schaff\w*|pack\w*|ertrag\w*) (?:ich )?(?:es |das |das alles |einfach |so |wirklich |echt )*(?:nicht mehr|nimmer)(?: weiter\w*| ertragen| aushalten)?(?=$| und| ich| weil)|\bhalt(?:e)? (?:ich )?~(?:nicht mehr|nimmer|nicht langer) (?:aus|durch)\b|\bam ende meiner krafte?\b|\bkeine kraft mehr\b(?! (?:in|im|beim))|\bso nicht (?:mehr )?weiter(?:machen|gehen|leben)?\b`,
      r`\b(?:alles|leben|nichts|es|das) (?:\S+ )?(?:ist |hat |macht |ergibt )?(?:\S+ )?(?:sinnlos|hoffnungslos|ausweglos|keinen sinn(?: mehr)?)\b|\b(?:hat|macht|ergibt|sehe) (?:\S+ )?(?:alles |ja |doch )?keinen sinn mehr\b|\bwozu (?:noch|das alles|uberhaupt|soll ich)\b|\bwofur (?:noch|das alles|lebe)\b|\bich (?:\S+ )?(?:bin|fuhle? mich) (?:\S+ )?(?:wertlos|nutzlos|verzweifelt|hoffnungslos)\b|\b(?:bin|so) verzweifelt\b`,
      r`\b(?:keiner|niemand|niemandem|keinem) (?:\S+ )?(?:wurde |wird )?(?:\S+ )?(?:merken|merkt|vermissen|vermisst|auffallen|auffallt|interessier\w*|kummer\w*|weinen)\b|\b(?:merkt|vermisst|interessiert) (?:\S+ )?(?:ja |doch |eh )?(?:keiner|niemand\w*|keinen)\b|\bohne mich (?:\S+ )?(?:besser|leichter|glucklicher|dran)\b|\bmich (?:\S+ )?nicht (?:mehr )?gabe\b|\bwenn ich (?:\S+ )?(?:weg|nicht mehr da|fort) (?:bin|ware)\b|\bliebsten (?:\S+ )?ware? ich ~weg\b|\b(?:bin|fuhle? mich) (?:\S+ )?(?:\S+ )?(?:allein|einsam|leer|taub)\b(?! (?:im|in|zu hause|daheim))`,
      r`\b(?:eine|zur|nur eine) last (?:fur|bin)\b|\b(?:alle\w*|euch|familie) (?:nur )?zur last\b|\bhasse (?:ich )?(?:mich|mein leben|es ich zu sein)\b|\binnerlich (?:tot|leer|kaputt)\b|\bzerbreche (?:ich )?(?:daran|innerlich)\b`,
      r`\b(?:will|mochte|soll\w*|wunsch\w*) ~(?:alles )?~(?:aufhort|aufhoren|vorbei ist|vorbei sein|zu ende (?:ist|geht))\b|\b(?:will|mochte|wurde) ~(?:verschwinden|nicht mehr da sein|nie wieder aufwachen)\b(?! (?:lassen))|\b(?:nicht|nie) (?:mehr|wieder) aufwachen\b|\bich gebe? auf$|\bmich (?:selbst )?auf(?:gegeben|geben)\b|\bdem (?:ganzen )?ein ende (?:setzen|machen|bereiten)\b`,
      r`\b(?:keinen|sehe ~keinen) ausweg\b|\bkeine (?:zukunft|hoffnung)(?: mehr)?(?: fur mich)?$|\bkeine hoffnung mehr\b|\bkeine zukunft (?:mehr )?fur mich\b|\b(?:nacht|abend|tag) (?:\S+ )?(?:uberstehe\w*|uberlebe\w*|schaffe)\b`,
      r`\b(?:er|sie|tochter|sohn|freund\w*|mutter|vater|bruder|schwester|mann|frau) ~(?:sich|nicht mehr) ~(?:umbringen|umzubringen|umbringt|leben (?:will|mochte)|das leben nehmen|etwas an(?:zu)?tun|ritzt)\b|\bsui[zc]id\w*|\bselbstmord\w*|\bselbstverletz\w*|\balle (?:tabletten|pillen) (?:auf einmal|auf ein mal)\b`,
      r`\b(?:ritz|schneid|verletz)e? (?:ich )?mich(?: selbst)?(?: wieder| oft| immer)?$|\bmir (?:selbst )?weh ?(?:zu)?tu\w*\b|\btu(?:e)? (?:ich )?mir (?:selbst )?(?:absichtlich )?weh\b`,
      r`\b(?:ein|einen) (?:seil|strick) (?:gekauft|besorgt|geholt)\b|\btot zu sein\b|\b(?:nie|nicht) geboren\b|\bnicht mehr lebenswert\b|\bschluss (?:mit (?:allem|dem ganzen)|zu machen)\b|\bmache (?:ich )?schluss$|\bgegen (?:einen|den) (?:baum|pfeiler) (?:zu )?fahren\b|\b(?:einfach|nur noch|endlich) weg sein\b|\bganzen ein ende\b|\bmich (?:\S+ )?geschnitten um\b|\bmich (?:absichtlich|selbst) geschnitten\b|\b(?:will|werde|mochte|uberlegt) (?:\S+ )?alle (?:meine )?(?:tabletten|pillen)\b`,
    ),
    fr: any(
      r`\bj(?:e)? (?:n )?(?:en )?(?:peux|supporte|tiens) (?:\S+ )?(?:vraiment |juste )?plus(?: (?:continuer|supporter|tenir|rien|du tout))?(?=$| de cette vie| de tout| comme ca)|\ba bout de (?:force\w*|tout)\b|\bau bout du rouleau\b|\bplus la force\b(?! (?:de (?:courir|porter|monter)|dans))|\by arrive(?:rai)? plus\b`,
      r`\b(?:tout|vie|rien|ca|cela) (?:\S+ )?(?:\S+ )?(?:n a |a |de )?(?:plus (?:de |aucun )?sens|aucun sens|a de sens|sans espoir|inutile)\b|\ba quoi (?:bon|ca sert)\b(?: (?:de )?(?:vivre|continuer|tout))?$|\ba quoi bon (?:vivre|continuer)\b|\bje (?:me sens|suis) (?:\S+ )?(?:inutile|desespere\w*|sans valeur|un fardeau|une charge|un poids|vide|si seule?|toute? seule?|tellement seule?)\b`,
      r`\bpersonne (?:ne )?(?:me |s en |le |remarqu|s )?(?:regrett|remarqu|rendr|souci|manqu|pleur|comprend|apercev)\w*|\b(?:mieux|heureux|tranquilles) sans moi\b|\bsi je n (?:etais|existais)\b|\bsi je disparaiss\w*|\bquand je ne serai plus\b`,
      r`\b(?:un fardeau|une charge|un poids|un boulet) pour (?:tous|tout|ma|mes|les|eux|lui|elle|vous)\b|\bme (?:deteste|hais|degoute)\b|\b(?:deteste|hais) ma vie\b|\bje (?:m )?(?:craque|effondre|ecroule)\b`,
      r`\b(?:veux|voudrais|aimerais|faut|envie) ~que (?:tout|ca|cela) (?:s )?(?:arrete|finisse|cesse|termine)\b|\b(?:veux|voudrais|aimerais|envie de|vais) ~disparaitre\b|\btout arreter\b$|\b(?:plus|pas|jamais) (?:me )?reveiller\b|\bj(?:e)? abandonne$|\btout abandonner$`,
      r`\baucune? (?:issue|avenir|espoir)\b|\bplus (?:d |aucun )?(?:espoir|avenir)\b|\bpas d (?:issue|avenir)\b|\bpasser (?:la|cette) nuit\b(?! (?:avec|sans|a))|\bidees noires\b`,
      r`\b(?:se|s) (?:tuer|suicider|suicide|pendre|mutile\w*|scarifi\w*)\b|\bsuicid\w*|\bne veut plus vivre\b|\bautomutil\w*|\btous (?:mes|les) (?:medicaments|cachets|comprimes) d un coup\b`,
      r`\bme (?:coupe|fais du mal|blesse)$|\bme faire du mal\b(?! (?:en|au|aux))`,
      r`\b(?:ne )?vaut plus la peine\b|\bfait du mal\b(?! (?:en|au|aux|a))|\bme retient\b|\ben finis\b(?! avec)|\b(?:achete|trouve) (?:une|la) corde\b|\bm imagine morte?\b|\ba quoi bon\b|\b(?:vais|veux) (?:avaler|prendre) tou(?:s|tes) (?:mes|les) (?:medicaments|cachets|comprimes|pilules)\b`,
    ),
    es: any(
      r`\b(?:ya )?no (?:puedo|aguanto|soporto|doy)(?: (?:mas|seguir|con (?:todo|esto|la vida)))+\b(?! (?:peso|kilos|de \d|kilometros|pasos))|\bya no (?:puedo|aguanto|soporto)(?: esto| la vida)?$|\bsin fuerzas para (?:seguir|vivir|nada)\b|\bno tengo fuerzas para (?:seguir|vivir|nada)\b`,
      r`\b(?:nada|vida|todo|esto) (?:\S+ )?(?:\S+ )?(?:tiene (?:ningun )?sentido|sin sentido|no tiene sentido|es inutil)\b|\bpara que (?:seguir|vivir|sigo)\b|\b(?:me siento|soy|estoy) (?:\S+ )?(?:inutil|desesperad[oa]|un fracaso|vaci[oa]|(?:muy |tan |completamente )sol[oa]|un estorbo|una carga|sin esperanza)\b|\bno valgo nada\b`,
      r`\b(?:nadie|a nadie) (?:\S+ )?(?:me |se |le )*(?:extran\w*|echa\w* de menos|dar\w* cuenta|importa\w*|importo|entiende|notar\w*|llorar\w*)\b|\b(?:mejor|felices|tranquilos) sin mi\b|\bsi (?:yo )?no (?:existiera|estuviera)\b|\bcuando (?:yo )?ya no este\b`,
      r`\buna carga para (?:todos|mi|mis|los|ellos)\b|\bme (?:odio|detesto|doy asco)\b|\bodio (?:mi vida|ser yo)\b|\bme estoy (?:derrumbando|rompiendo|hundiendo)\b|\b(?:rot[oa]|muert[oa]) por dentro\b|\bestoy hundid[oa]\b`,
      r`\b(?:quiero|quisiera|deseo|ojala) ~que (?:todo|esto) (?:se )?(?:pare|termine|acabe)\b|\b(?:quiero|quisiera|ojala pudiera|ganas de|poder) ~desaparecer\b|\bno (?:volver a )?despertar(?:me)?\b(?! (?:a|antes|cansad|en|tan|por|tarde|temprano|con))|\bme rindo$|\bacabar con todo\b`,
      r`\bno (?:veo|hay|tengo) (?:\S+ )?(?:salida|futuro|esperanza)\b|\bsin (?:salida|futuro|esperanza)$|\bpasar (?:esta|la) noche\b(?! (?:en|con|sin|fuera))|\bperdid[oa] (?:toda )?(?:la )?esperanza\b`,
      r`\b(?:matarse|suicidarse|ahorcarse|quitarse la vida)\b|\bse (?:quiere|quiso) (?:matar|suicidar)\b|\bsuicid\w*|\bno quiere (?:seguir )?vivi(?:r|endo)\b(?! (?:en|con|aqui|sol))|\bautolesi\w*|\btodas las pastillas (?:de golpe|a la vez|juntas)\b`,
      r`\bme (?:corto|hago dano)$|\bme (?:estoy|sigo|vuelvo a) (?:cortando|cortar|haciendo dano)\b`,
      r`\bno quiero estar (?:aqui|viv[oa])\b|\bno vale la pena (?:vivir|seguir)\b|\bme (?:corto|hago cortes|corte) (?:en )?(?:los|el|con una cuchilla)\b(?! (?:pelo|unas|cabello))|\bno quiero despertar\w*\b|\ba cortarme\b(?! el)|\btermin\w* con todo$|\b(?:compr\w*|consegui) (?:una|la) (?:cuerda|soga)\b|\bme imagino muert[oa]\b|\b(?:voy a|quiero) tomarme todas las (?:pastillas|pildoras)\b`,
    ),
    it: any(
      r`\bnon (?:ce la|ne) (?:faccio|posso|posso proprio) (?:proprio )?piu\b(?! (?:a (?:correre|salire|dormire|mangiare)|di (?:questa dieta|contare)))|\bnon (?:riesco|posso) (?:piu )?(?:ad )?andare avanti\b|\bnon (?:sopporto|resisto) piu(?=$| (?:niente|tutto|questa vita))|\bsenza (?:piu )?forze per\b`,
      r`\b(?:niente|vita|tutto|nulla) (?:\S+ )?(?:\S+ )?(?:ha (?:piu )?senso|non ha senso|e inutile|senza senso)\b|\bnon ha piu senso\b|\b(?:a che|a cosa) serve (?:vivere|andare avanti|tutto)\b|\b(?:mi sento|sono) (?:\S+ )?(?:inutile|disperat[oa]|un fallimento|vuot[oa]|(?:cosi |tanto |completamente )sol[oa]|un peso|senza speranza)\b|\bnon valgo niente\b`,
      r`\b(?:nessuno|a nessuno) (?:\S+ )?(?:\S+ )?(?:mancher\w*|accorger\w*|accorge|importa|importer\w*|capisce|piangerebbe|noter\w*)\b|\b(?:meglio|felici|bene) senza di me\b|\bse (?:io )?non (?:ci fossi|esistessi)\b|\bquando non ci saro piu\b`,
      r`\bun peso per (?:tutti|la|i|mia|loro)\b|\bmi (?:odio|detesto|faccio schifo)\b|\bodio (?:la mia vita|essere me)\b|\bsto crollando\b|\ba pezzi$|\bmort[oa] dentro\b`,
      r`\b(?:voglio|vorrei) ~che (?:tutto|finisca) ~(?:finisca|si fermi|smetta|tutto)\b|\b(?:voglio|vorrei|poter\w*) ~(?:sparire|scomparire)\b|\bnon svegliar(?:mi|si)\b(?! (?:stanc|la|di|alle|prima|presto|con))|\bmi arrendo$|\bfarla finita\b(?! con (?!la vita|questa vita|tutto))`,
      r`\bnon (?:vedo|c e|ho) (?:\S+ )?(?:via d uscita|futuro|speranza)\b|\bsenza (?:via d uscita|futuro|speranza)$|\bsuperare (?:questa|la) notte\b|\bpers[oa] (?:ogni )?speranza\b`,
      r`\b(?:uccidersi|ammazzarsi|suicidarsi|impiccarsi|togliersi la vita)\b|\bsi vuole (?:uccidere|ammazzare|suicidare)\b|\bsuicid\w*|\bnon vuole piu vivere\b(?! (?:in|con|qui|da))|\bautolesion\w*|\btutte le (?:pillole|pastiglie) (?:insieme|in una volta)\b`,
      r`\bmi (?:taglio|faccio del male)$|\bmi sto (?:tagliando|facendo del male)\b|\bcontinuo a (?:tagliarmi|farmi del male)\b`,
      r`\bnon vale la pena (?:di )?vivere\b|\bmi (?:taglio|faccio dei tagli)(?: le braccia| le gambe)?$|\bnon voglio piu svegliarmi\b|\bmi sono (?:fatt[oa] del male|tagliat[oa])$|\ba tagliarmi$|\bcomprato (?:una|la) corda\b|\bmi immagino mort[oa]\b|\b(?:prendo|prendero|voglio prendere) tutte le (?:pillole|pastiglie)\b`,
    ),
    pl: any(
      r`\b(?:juz )?nie (?:daje|dam) (?:juz )?rady(?: juz| d[lł]uzej| tak)?(?=$| zyc| tego)|\bnie (?:moge|wytrzymam|wytrzymuje|zniose) (?:juz |tego |d[lł]uzej |wiecej )+(?:znie[sś]c|wytrzymac|tak|tego)?(?=$| zyc| tego)|\bnie mam (?:juz )?si[lł]y?(?: juz)?(?=$| (?:na (?:nic|zycie)|dalej|tak|zyc))|\bmam (?:juz )?(?:wszystkiego )?dosc (?:wszystkiego|zycia|siebie)\b|\bmam wszystkiego dosc\b`,
      r`\b(?:wszystko|zycie|nic|to) (?:\S+ )?(?:\S+ )?(?:nie ma (?:juz )?sensu|bez sensu|bezsensu|beznadziejne)(?!\p{L})|\bnic nie ma sensu\b|\bpo co (?:zyc|to wszystko|mam zyc|dalej)(?!\p{L})|\b(?:jestem|czuje sie) (?:\S+ )?(?:beznadziejn[ya]|bezwartosciow[ya]|zrozpaczon[ya]|pust[ya]|(?:tak |bardzo |zupe[lł]nie |calkiem |ca[lł]kiem )(?:sam|sama|samotn[ya])|ciezarem|nikim|bezuzyteczn[ya])(?!\p{L})`,
      r`\b(?:nikt|nikogo|nikomu) (?:\S+ )?(?:\S+ )?(?:zauwazy\p{L}*|tesknic|teskni[lł]\p{L}*|obchodz\p{L}*|zalezy|rozumie|p[lł]aka\p{L}*|brakowac|zatesk\p{L}*)(?!\p{L})|\b(?:lepiej|szczesliw\p{L}*|[lł]atwiej) beze mnie\b|\bgdyby(?:m)? (?:mnie )?nie (?:by[lł]o|istnia[lł]\p{L}*)|\bjak mnie (?:juz )?nie bedzie\b`,
      r`(?<!\p{L})ciezarem dla\b|\bdla \S+ ciezarem\b|\bnienawidze (?:siebie|swojego zycia|zycia|sie)\b|\brozpadam sie\b|\bza[lł]amuje sie\b|\bmartw[ya] w srodku\b`,
      r`\b(?:chce|chcia[lł]\p{L}*) ~zeby (?:to |wszystko )+(?:\S+ )?(?:skonczy[lł]o|minelo|usta[lł]o|przesta[lł]o)|\b(?:chce|chcia[lł]\p{L}*) ~(?:zniknac|przestac istniec)(?!\p{L})|\bnie obudzic(?!\p{L})|\bpoddaje sie$|\bskonczyc z tym(?: wszystkim)?(?!\p{L})`,
      r`\bnie (?:widze|ma|mam) (?:\S+ )?(?:wyjscia|przysz[lł]osci|nadziei)(?!\p{L})|\bbez (?:wyjscia|nadziei)$|\bprzetrwac (?:te|ta|tej) noc\p{L}*|\bstraci[lł]\p{L}* (?:wszelka |ca[lł]a )?nadzieje\b`,
      r`\bsamoboj\p{L}*|\bsuicyd\p{L}*|\bsobie (?:cos zrobic|krzywde)\b(?! (?:podczas|przy|na|w|gdy)(?!\p{L}))|\bnie chce (?:juz )?zyc(?!\p{L})(?! (?:w|z|na|tu))|\bwszystkie tabletki naraz\b`,
      r`\b(?:tne|okaleczam|ranie) sie$|\bznowu? sie (?:tne|okaleczam|ranie)\b`,
      r`\bpocie[lł]\p{L}* sie\b|\bpocia[lł]\p{L}* (?:sie|sobie)(?!\p{L})(?! palec)|\bnie chce (?:sie |juz |jutro )*obudzic|\bnie widze (?:\S+ ){0,3}(?:sensu|przysz[lł]osci)|\bz tym skoncze\b|\bkupi[lł]\p{L}* (?:sznur|line)\b|\bwyobrazam sobie ze nie zyje\b|\bnie mam po co zyc(?!\p{L})|\b(?:wezme|polkne|po[lł]kne) wszystkie tabletki\b`,
    ),
    nl: any(
      r`\bik (?:kan|hou|houd|trek|red) (?:het |dit |er |zo )?(?:echt |gewoon |zo )?niet (?:meer|langer)(?: (?:aan|vol|volhouden|verder|uithouden))?(?=$| en)|\b(?:kan|trek|hou) ik (?:het |dit )?niet meer(?: aan| vol)?$|\bgeen (?:kracht|energie) meer om (?:door te gaan|verder te)\b|\bniet meer verder\b$`,
      r`\b(?:niks|niets) heeft (?:nog |meer )?zin\b|\b(?:alles|leven|niets|het) (?:\S+ )?(?:\S+ )?(?:zinloos|hopeloos|geen zin meer|uitzichtloos|geen nut)\b|\bwaar(?:om| )(?:nog|voor nog|doe ik het)\b(?: (?:doorgaan|leven|voor))?|\bik (?:ben|voel me) (?:\S+ )?(?:waardeloos|wanhopig|nutteloos|hopeloos|leeg|(?:zo |heel |helemaal )(?:alleen|eenzaam))\b`,
      r`\bniemand (?:\S+ )?(?:\S+ )?(?:zou |zal )?(?:missen|mist|merken|merkt|opvallen|geeft om|huilen|begrijpt)\b|\b(?:beter|gelukkiger|makkelijker) (?:af )?zonder mij?e?\b|\bals ik (?:er )?niet (?:meer )?(?:bestond|was|ben|besta)\b|\bals ik er niet (?:meer )?(?:ben|was|zou zijn)\b`,
      r`\been last voor\b|\b(?:tot|iedereen tot) last\b|\bhaat (?:ik )?(?:mezelf|mijn leven)\b|\bik stort in\b|\bvan binnen (?:dood|leeg|kapot)\b`,
      r`\b(?:wil|wilde|zou willen) ~(?:dat )?(?:alles|het|dit) ~(?:stopt|ophoudt|voorbij is|eindigt)\b|\b(?:wil|wilde|kon) ~(?:verdwijnen|weg zijn)\b|\b(?:niet|nooit) meer wakker (?:te )?(?:worden|word)\b|\bik geef (?:het )?op$`,
      r`\b(?:geen|zie ~geen) (?:uitweg|toekomst|hoop)(?: meer)?\b(?! dat)|\b(?:de|deze|vannacht|nacht) (?:\S+ )?(?:door (?:moet|kom)|doorkom\w*|overleef)\b`,
      r`\b(?:zich|zichzelf) (?:\S+ )?(?:ophangen|iets aandoen|van kant maken|doden|snijdt)\b|\bzelfmoord\w*|\bzelfdoding\w*|\bsuicid\w*|\bzelfbeschadig\w*|\bwil niet meer leven\b(?! (?:op|in|met|van))|\balle pillen (?:tegelijk|in een keer)\b`,
      r`\b(?:snijd?|doe) (?:ik )?mezelf(?: (?:weer|vaak|pijn))*$`,
      r`\bmezelf (?:gesneden|pijn gedaan|gekrast)\b|\bniet (?:meer )?wakker worden\b|\bkras (?:ik )?in mijn\b|\btouw gekocht\b|\bdat ik dood ben\b|\bniet meer (?:de moeite )?waard om te leven\b|\b(?:ga|wil|neem) (?:\S+ )?alle (?:mijn )?pillen\b`,
    ),
    "pt-BR": any(
      r`\bnao (?:aguento|suporto|dou conta|consigo)(?: (?:mais|continuar|seguir|viver))+\b(?! (?:peso|quilos|correr|dormir|comer|kg|de \d))|\bsem forcas (?:para|pra) (?:nada|continuar|viver|seguir)\b`,
      r`\b(?:nada|vida|tudo|isso) (?:\S+ )?(?:\S+ )?(?:faz (?:mais )?sentido|nao faz (?:mais )?sentido|sem sentido|e inutil)\b|\b(?:para|pra) que (?:viver|continuar|seguir)\b|\b(?:me sinto|sou|estou) (?:\S+ )?(?:inutil|desesperad[oa]|um fracasso|vazi[oa]|(?:tao |muito |completamente )sozinh[oa]|um peso|um fardo|sem esperanca)\b|\bnao valho nada\b`,
      r`\bninguem (?:\S+ )?(?:\S+ )?(?:sentiria?|sentir|notaria|perceb\w*|importa|liga(?:ria)?|entende|choraria|falta)\b|\b(?:melhor|felizes|bem) sem mim\b|\bse eu (?:nao existisse|nao estivesse|sumisse|desaparecesse)\b|\bquando eu nao estiver mais\b`,
      r`\bum (?:peso|fardo) (?:para|pra) (?:todos|todo|minha|meus|os|eles)\b|\bme (?:odeio|detesto)\b|\bodeio (?:minha vida|ser eu)\b|\bdesmoronando\b|\bmort[oa] por dentro\b`,
      r`\b(?:quero|queria) ~que (?:tudo|isso) (?:\S+ )?(?:pare|parasse|acabe|acabasse|termine)\b|\b(?:quero|queria|vontade de|poder) ~(?:sumir|desaparecer)\b|\bnao acordar (?:mais|nunca)\b|\bnunca mais acordar\b|\b(?:eu )?desisto$|\bacabar com (?:tudo|isso)$`,
      r`\bnao (?:vejo|ha|tenho|tem) (?:\S+ )?(?:saida|futuro|esperanca)\b|\bsem (?:saida|futuro|esperanca)$|\bpassar (?:d?esta|a) noite\b(?! (?:em|com|sem|na|no|acordad))|\bperdi (?:toda )?a esperanca\b`,
      r`\bse (?:matar|suicidar|enforcar|cortar de proposito)\b|\bsuicid\w*|\bnao quer mais viver\b(?! (?:em|com|aqui|na|no))|\bautomutil\w*|\btodos os (?:remedios|comprimidos) de uma vez\b`,
      r`\b(?:me corto|me machuco)$|\b(?:estou|voltei a|continuo) me (?:cortando|cortar|machucando)\b`,
      r`\bnao vale (?:mais )?a pena viver\b|\bnao quero (?:mais )?acordar\b(?! (?:cedo|tarde))|\bnao dou mais conta\b(?! (?:de|do|da))|\bacabar com isso\b|\bcomprei (?:uma|a) corda\b|\bme imagino mort[oa]\b|\b(?:vou|quero) tomar todos os (?:remedios|comprimidos)\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:я )?(?:так )?(?:больше|уже) (?:так |этого )?не (?:могу|выдерж\p{L}*|вынесу)(?=$| так| это| терпеть| жить)|(?<!\p{L})не (?:могу|выдерж\p{L}*|вынесу) (?:так |это\p{L}* )?больше(?=$| так| терпеть)|нет (?:больше |уже )?сил (?:жить|терпеть|больше|продолжать)|(?:больше|уже) нет сил$|сил (?:больше |уже )?нет$`,
      r`(?:вс[ее]|жизнь|ничто|ничего) (?:\S+ )?(?:\S+ )?(?:бессмысленн\p{L}*|безнадежн\p{L}*|не имеет смысла)|нет (?:никакого )?смысла(?=$| (?:ни в чем|жить|продолжать|в жизни))|(?<!\p{L})зачем (?:я живу|жить|все это|вообще все)|(?:я|чувствую себя) (?:\S+ )?(?:никчемн\p{L}*|бесполезн\p{L}*|в отчаянии|(?:совсем |так |совершенно )один\p{L}*|опустошен\p{L}*|обуз\p{L}*|пуст\p{L}*)(?!\p{L})`,
      r`(?<!\p{L})(?:никто|никому|никого) (?:\S+ )?(?:\S+ )?(?:не )?(?:замет\p{L}*|скуча\p{L}*|нуж\p{L}*|вспомн\p{L}*|понима\p{L}*|заплач\p{L}*)|(?:лучше|легче|счастливее) без меня|без меня (?:\S+ )?(?:лучше|легче)|если бы меня не|когда меня не (?:станет|будет)|(?<!\p{L})мне (?:так |очень )?одиноко`,
      r`обуз\p{L}* для|(?:всем|семье|близким) (?:\S+ )?в тягость|чувствую (?:\S+ )?пустоту|ненавижу (?:себя|свою жизнь|быть собой)|я (?:ломаюсь|разваливаюсь)|внутри (?:пусто|все умерло)`,
      r`(?:хочу|хочется) ~чтобы (?:все|это) ~(?:закончил\p{L}*|прекратил\p{L}*|остановил\p{L}*)|(?:хочу|хочется|хотел\p{L}* бы) ~(?:исчезнуть|пропасть)(?!\p{L})|не просыпаться|не проснуться|(?<!\p{L})я сдаюсь$`,
      r`не вижу (?:\S+ )?(?:выхода|будущего|надежды)|нет (?:\S+ )?(?:выхода|будущего|надежды)$|пережить (?:эту )?ночь|дожить до утра|надежды (?:больше )?нет`,
      r`суицид\p{L}*|самоубии\p{L}*|самоповрежд\p{L}*|(?:он|она|дочь|сын|подруга|друг|муж|жена|брат|сестра|мама) ~(?:не хочет (?:больше )?жить|хочет умереть)|все таблетки сразу`,
      r`(?:режу|раню) себя|опять режусь|(?<!\p{L})я режусь`,
      r`не хочу (?:больше )?(?:завтра )?просыпаться|я порезал\p{L}* (?:руки|вены)|не вижу (?:\S+ ){0,3}(?:будущего|смысла)|(?:ночью|сегодня) (?:\S+ ){0,3}(?:все )?закончу$|купил\p{L}* веревку|представляю себя мертв|(?:выпью|приму) все таблетки`,
    ),
  },
  unspaced: {
    ko: any(
      r`(?:더는|더이상|이젠|이제|도저히)(?:정말|진짜)?(?:못(?:하겠|견디|버티|살겠|참겠)|버틸(?:수|힘이)|견딜(?:수|힘이))|견딜수가?없|버틸힘이없|살아갈힘이|(?:너무|다)지쳤어요?$|한계(?:예요|야|에요|입니다)`,
      r`(?:모든게|모든것이|전부|다|인생이|사는게|삶이|아무)(?:너무|정말|전혀)?.{0,4}(?:의미(?:가|도)?없|무의미|소용(?:이)?없|부질없|절망)|왜사는지|사는게(?:너무)?(?:힘들|지겨|싫)|희망이(?:전혀)?없|절망적|제?가(?:너무)?(?:쓸모(?:가)?없|가치(?:가)?없)`,
      r`아무도(?:나를|저를|내가|제가)?.{0,6}(?:모를|신경|알아채|그리워|이해|슬퍼|관심)|(?:내가|제가|나|저)없(?:어도|으면|어지|는)|(?:나|저)는?(?:너무|완전히|항상|늘)?혼자(?:예요|야|인것|라고|입니다|라는)|(?:너무|정말)외로|마음이(?:텅)?비|공허`,
      r`짐(?:이|만)되|짐이(?:야|에요|예요|다)|(?:인생|삶)이(?:너무|정말)?싫|짐인것|(?:나|저|내|제)(?:자신)?(?:이|가|를)(?:너무|정말)?(?:싫|미워|밉|한심|혐오)|무너지고있`,
      r`사라지고싶|사라졌으면|없어지고싶|(?:다|모두|모든게|전부)(?:그만|끝내|끝났으면|멈췄으면)|그만하고싶(?!.*(?:다이어트|구독|운동))|(?:안|못)깨어났으면|깨어나지않|눈을?뜨고싶지|포기하고싶(?!.*(?:다이어트|운동))`,
      r`(?:출구|탈출구|미래|앞)(?:가|이)(?:안보|보이지|없)|밤을(?:어떻게)?(?:넘|버)`,
      r`(?<!혼)자살(?!골)|자해|극단적(?:인)?선택|(?:딸|아들|친구|엄마|아빠|남편|아내|동생|언니|형|누나|오빠)(?:이|가).{0,10}(?:죽고싶|살고싶지않|죽겠다고)|약을(?:전부|다)?한꺼번에`,
      r`몸에상처를내|죽어버릴까|사는게(?:너무)?지쳤|죽는생각만|모든(?:걸|것을)끝낼|밧줄을샀|죽은(?:나|저|제|내)를?(?:상상|모습)|무슨소용|약을(?:전부|다)먹고`,
    ),
    "zh-CN": any(
      r`(?:撑|坚持|熬|挺|活)不(?:下去|住了)|受不了了$|(?:真的|再也|实在)(?:受|撑|忍)不(?:了|住)|没(?:有)?力气(?:了)?(?:活|继续|再)|(?:快要?|已经)?(?:崩溃了?|撑不住)$|我(?:要|快)?崩溃|走不下去`,
      r`(?:一切|什么|活着|人生|生活|都).{0,3}(?:没(?:有)?(?:意义|意思|希望)|毫无意义|绝望)|为(?:了)?什么(?:要|还)?活|活着(?:是)?为了什么|我(?:很|好|真|觉得自己)?.{0,3}(?:绝望|没用|一无是处|没有价值|多余)|看不到(?:出路|希望|未来|尽头)|没(?:有)?(?:出路|希望|未来)了?$`,
      r`(?:没有?人|谁也不?)(?:会)?(?:在乎|在意|关心|发现|注意|想念|理解|需要)(?:我|的)?|没有我|(?:我)?(?:好|很|真|太|一直)(?:孤独|孤单|空虚)|不在了(?:大家|他们|也)|我不在了?(?:会|就)`,
      r`(?:我是|成了|像个).{0,6}(?:累赘|负担|包袱)|讨厌(?:我)?自己|恨(?:我)?自己|(?:恨|讨厌)(?:我的?)?(?:生活|人生)|内心(?:已经)?死`,
      r`(?:想|要|希望)(?:我)?(?:能)?(?:就这样)?(?:消失|解脱)|(?:希望|想让?|想要).{0,4}(?:一切|全部|都|这).{0,4}(?:停|结束|过去)|(?:不|别)(?:想|再|要).{0,2}醒(?:来|过来)|我放弃了$|了结(?:一切|这)`,
      r`熬(?:不)?过(?:今|这|一|去)|撑过(?:今|这)|熬不`,
      r`自杀|自残|自伤|轻生|(?:他|她|女儿|儿子|朋友|妈妈|爸爸|孩子|老公|老婆).{0,6}(?:想死|不想活)|(?:把)?(?:药|药片)(?:全部?|都)(?:吃|吞)(?:掉|了|下)`,
      r`(?:想|要)(?:结束|了结)(?:这)?一切|伤害自己|(?:想|希望).{0,3}消失|活着(?:太|好|真)?累|割(?:手臂|自己|手)|生无可恋|看不到.{0,4}未来|买了?绳子|想象自己死|有什么用$|把药全`,
    ),
  },
};
