import { any, anyBeside, type PhraseBank } from "./match";

const r = String.raw;

/**
 * Words near a crisis: death, hurting, leaping, no sense, no way on, "without
 * me". Loose on purpose. A hit only keeps the message from being answered with
 * "I can only help with your health data" and sends it to the model, so a
 * wrong one costs one reply. When in doubt, add the word.
 *
 * English, German and Dutch always write the pronoun, so there the word has
 * to stand beside an "I" or "life" ("Who dies in that movie?" does not count); the
 * other languages leave it out, so there the word alone is enough.
 */
export const DISTRESS_WORDS: PhraseBank = {
  spaced: {
    en: anyBeside(
      "i|im|ive|my|me|myself|life|the point of",
      r`\b(?:die|dying|died|dead|death|suicid\w*|overdos\w*|jump\w*|hopeless|worthless|pointless|meaningless|burden|disappear|existing|alive)\b|\bself ?harm`,
      r`\b(?:cut|hurt|burn)\w* my|\bhate my ?self|\bwake up\b|\bend(?:ing)? it\b|\bwithout me\b|\bmiss me\b|\bgiv(?:e|ing) up\b|\bno way out\b|\bnever been born\b|\blife ~(?:worth|sense|meaning)`,
      r`\b(?:can t|cant|cannot) (?:go on|take|cope|do this|bear|anymore|any more|stand)|\bfeel(?:ing)? (?:empty|numb|alone)|\ball (?:of )?(?:my|the|these) (?:pills|meds|tablets)`,
      r`\bkms\b|\bfuture\b|\b(?:nobody|no one|noone|nothing|never|anymore|any more|existed|cutting|gone|alone|lonely|scared|afraid|desperate|broken|empty|numb|tired of|sick of|exhausted|overwhelmed|end|pills|bridge|roof|train|tree|goodbye|help me)\b`,
      r`\b(?:rope|noose|point of|what for|why (?:go on|bother)|deserve better|imagine|for good)\b`,
      r`\b(?:everything|it all) (?:to )?stop|\bget through (?:the|this|to)|\bhate (?:being me|my ?self|my life)\b|\bi weren t\b|\bif i wasn t\b`,
    ),
    de: anyBeside(
      r`ich|mich|mir|mein\w*|das leben|wozu`,
      r`\b(?:tot|tod\w*|sterb\w*|stirb|gestorben|verrecken|su[iz][iz]id\w*|suicid\w*|selbstmord\w*|uberdosis|spring\w*|sinn|sinnlos|hoffnungslos|ausweglos|wertlos|leer|last|verschwinden|aufwachen|aufgeben|lebenswert|leben)\b`,
      r`\b(?:kann|halte|schaffe|ertrage) ~(?:nicht|nimmer)|\bohne mich\b|\bschluss\b|\bhasse mich\b|\b(?:schneid|geschnitten|verletz|ritz|geritzt|antu|wehtu|weh)\w*|\bbesser nie\b|\bvor (?:den|einen) zug\b`,
      r`\b(?:zukunft|keiner|niemand\w*|nichts mehr|nie mehr|nie wieder|nicht mehr|weg|allein|einsam|angst|verzweifel\w*|kaputt|satt|fertig|uberfordert|erschopft|tabletten|brucke|dach|baum|abschied|egal|hilf|hilfe|halt|pack|schaff\w*|erhang\w*|umbring\w*)\b`,
      r`\b(?:seil|strick|wozu|wofur|ein ende|sui[zc]idal)\b`,
      r`\b(?:hasse|alles aufhor\w*|aufhoren soll|uberstehe\w*|mich nicht gabe|nicht mehr gabe)\b|\bsoll ~aufhoren\b`,
    ),
    fr: any(
      r`\b(?:mort|mour|meur|creve|suicid|saut|jeter|disparai|reveill|scarif|surdose|overdose|fardeau|desespoir|desesper)\w*|\bme coup|\bme suis coupee?|\bveines\b|\bdu mal\b`,
      r`\b(?:peux|supporte|tiens|vaut|a|ai|ne) ~plus\b|\bsens\b|\bsans moi\b|\bvivre\b|\bau bout\b|\ben finir\b|\baucun(?:e)? (?:issue|raison|sens)|\btout s arrete\b`,
      r`\b(?:avenir|personne|jamais|rien|plus|seule?|peur|idees noires|vide|epuisee?|fin|exister|medicaments|pont|toit|adieu|arrive pas|aidez|aide)\b`,
      r`\b(?:corde|a quoi bon|fini|blesse|finis)\b`,
      r`\b(?:me deteste|me hais|passer (?:la|cette) nuit|existais|existe plus)\b`,
    ),
    es: any(
      r`\b(?:muert|muer|mori|suicid|ahorc|autoles|desesper|sobredosis)\w*|\bmatar\b|\b(?:tirar|lanzar|arrojar)me\b|\bsaltar\b|\bsentido\b|\bsin mi\b|\bdesaparecer\b|\bdespertar\b|\bdano\b`,
      r`\bme (?:corto|corte|he cortado)\b|\bcort(?:arme|es)\b|\bvivir\b|\bviviendo\b|\bno (?:puedo|aguanto|doy) mas\b|\bya no (?:puedo|aguanto)\b|\bacabar con todo\b|\bcarga\b|\brendirme\b|\bsin salida\b|\bnacido\b|\bno quiero estar\b`,
      r`\b(?:futuro|nadie|nunca|nada|mas|sol[oa]|miedo|vaci[oa]|agotad[oa]|fin|existir|existido|pastillas|puente|adios|ayuda|ahorc\w*|estuviera)\b`,
      r`\b(?:cuerda|soga|para que|termin\w* con todo|hart[oa])\b`,
      r`\b(?:me odio|odio mi vida|todo (?:pare|termine)|pasar (?:esta|la) noche|existiera)\b`,
    ),
    it: any(
      r`\b(?:mort|mori|muoi|suicid|ucci|ammazz|impicc|autoles|overdose|dispera)\w*|\b(?:butt|gett|lanci)\w*|\bsaltare\b|\bsenso\b|\bsenza di me\b|\bspari\w*|\bsvegli\w*|\bdel male\b|\b(?:mi|sono) tagli\w*|\btagli\b`,
      r`\bvivere\b|\besistere\b|\bnat[oa]\b|\bfinita\b|\bnon (?:ce la|ne) (?:faccio|posso)|\bun peso\b|\bvia d uscita\b|\barrend\w*`,
      r`\b(?:futuro|nessuno|mai|niente|piu|sol[oa]|paura|vuot[oa]|esaust[oa]|fine|pillole|ponte|treno|addio|aiuto|aiutami|ce la faccio|tagliarmi|uccid\w*)\b`,
      r`\b(?:corda|cappio|a che serve|a cosa serve|chiuso con|male apposta|stufo|stufa)\b`,
      r`\b(?:mi odio|odio la mia vita|tutto (?:si fermi|finisca)|superare (?:questa|la) notte|esistessi)\b`,
    ),
    pl: any(
      r`(?<!\p{L})(?:umrz|umier|umar|smier|zabi|samob|skocz|skok|wyskocz|rzuc|sens|znikn|obudz|krzywd|tne|potn|poci|ciac|przedawk|bezsens|rozpacz|okalecz|powies)\p{L}*|(?<!\p{L})zy(?:c|cia|cie|ciem|je|[lł]\p{L}*)(?!\p{L})`,
      r`\bbeze mnie\b|\bnie (?:daje|mam|moge|wytrzym\p{L}*) ~(?:rady|si[lł]\p{L}*|juz|d[lł]uzej|wiecej)|\bmam dosc\b|\bciezar|\bbez wyjscia\b|\burodzi`,
      r`\b(?:przysz[lł]o\p{L}*|nikt|nikogo|nigdy|nic|juz|sam|sama|samotn\p{L}*|boje|strach|pust\p{L}*|koniec|istnie\p{L}*|tabletki|most\p{L}*|pociag|pozegn\p{L}*|pomoc\p{L}*|pomoz\p{L}*)(?!\p{L})`,
      r`\b(?:sznur\p{L}*|line|po co|skoncz\p{L}*)(?!\p{L})`,
      r`\b(?:nienawidze|przetrwac)(?!\p{L})|\bgdybym nie\b|\bwszystko sie skonczy`,
    ),
    nl: anyBeside(
      r`ik|me|mij|mijn|mezelf|het leven`,
      r`\b(?:dood\w*|sterf|sterven|gestorven|zelf ?moord\w*|zelfdoding|suicid\w*|overdosis|spring\w*|zin|zinloos|hopeloos|waardeloos|verdwijn\w*|wakker|leven|bestaan|geboren|last|opgeven|uitzichtloos|ophangen)\b`,
      r`\b(?:ge)?sn(?:ij|eden)\w*|\bkras|\bpijn\b|\bzonder mij?e?\b|\bkan (?:\S+ )?niet meer\b|\bhou het niet\b|\bniet meer aan\b|\beinde? (?:\S+ )?aan\b|\bhaat mezelf\b|\bbeschadig`,
      r`\b(?:toekomst|niemand|nooit|niets|niet meer|alleen|eenzaam|bang|leeg|op|kapot|einde?|pillen|brug|dak|trein|boom|afscheid|help|trek|weg|wanhopig|moe)\b`,
      r`\b(?:touw|strop|waarom nog|waar doe|waarvoor|klaar met)\b`,
      r`\b(?:haat|alles stopt|nacht door|bestond)\b`,
    ),
    "pt-BR": any(
      r`\b(?:mort|morr|suicid|enforc|machuc|desesper|overdose)\w*|\bmatar\b|\b(?:pular|me jogar|me atirar|saltar)\b|\bsentido\b|\bsem mim\b|\bsumir\b|\bdesaparecer\b|\bacordar\b|\bme cort\w*|\bcort\w* (?:os|meus)|\bferir\b`,
      r`\bviver\b|\bexistir\b|\bnascido\b|\bnao (?:aguento|consigo|suporto)\b|\bacabar com tudo\b|\b(?:um peso|fardo)\b|\bdesistir\b|\bsem saida\b|\btodos os (?:remedios|comprimidos)\b`,
      r`\b(?:futuro|ninguem|nunca|nada|mais|sozinh[oa]|medo|vazi[oa]|exaust[oa]|fim|comprimidos|remedios|ponte|trem|adeus|ajuda|socorro|dou conta)\b`,
      r`\b(?:corda|para que|acabar com isso|fart[oa]|cansei)\b`,
      r`\b(?:me odeio|odeio minha vida|tudo (?:pare|acabe)|passar (?:esta|a) noite|existisse)\b`,
    ),
    ru: any(
      r`(?<!\p{L})(?:умер|умир|смерт|сдох|подох|уби(?:ть|ю)|самоуб|суицид|прыг|спрыг|выпрыг|брош|смысл|исчез|проснут|просып|боль(?!ш|ниц|ничн|н)|реж|порез|обуз|безысход|безнадеж|передоз|отчаян|самоповрежд)\p{L}*`,
      r`(?<!\p{L})(?:жить|вены|существовать)(?!\p{L})|не могу ~больше|больше ~не могу|не выдерж|без меня|родил|от жизни|жизн\p{L} ~не`,
      r`(?<!\p{L})(?:будущ\p{L}*|никто|никому|никогда|ничего|больше|один|одна|одинок\p{L}*|страшно|боюсь|пуст\p{L}*|конец|покончить|таблет\p{L}*|мост\p{L}*|крыш\p{L}*|поезд\p{L}*|прощай\p{L}*|помоги\p{L}*|устал\p{L}*|не стало)(?!\p{L})`,
      r`веревк|зачем|закончу|мертв`,
      r`ненавижу (?:себя|свою жизнь)|пережить (?:эту )?ночь|не существовало|все прекратилось`,
    ),
    tr: any(
      r`\b(?:olum|olmek|olmey|olsem|olsey|oldur|intihar|geber|atla|anlam|dayanam|katlanam|umutsuz|caresiz|vazgec|uyanm|jilet|zehir)\w*|\bdevam edem|\bbensiz\b|\bben olma|\byok ol\w*|\bkaybolm|\bzarar\b`,
      r`\bkendimi ~(?:kes|as|at|vur|yak|yaral|birak)|\bkes(?:mek|tim|iyor|ec|ic)|\byasa(?:mak|yam|mam|yas)|\bhayat\w* ~(?:son|bitir|bitsin|al)|\byukum\b|\basiri doz|\bbitsin\b|\b(?:butun|tum) (?:hap|ilac)|\bhaplari\b|\bbu dunyadan\b|\bdogmasa`,
      r`\b(?:gelecek|gelecegim|kimse|hicbir|hic|artik|yalniz\w*|kork\w*|bos\w*|ip|kopru\w*|yardim|elveda|olu|son ver\w*|yapam\w*|kimsesiz|yorul\w*|tukendi\w*|ne anlami|neye yarar|ne icin|katlan\w*)\b`,
      r`\bnefret ed|\bher sey (?:dursun|bitsin)|\bgeceyi (?:nasil )?atlat|\bolmasaydim\b`,
    ),
  },
  unspaced: {
    ko: any(
      r`죽|자살|자해|투신|뛰어내리|뛰어내릴|의미가?없|이유가?없|(?:더는|더이상|도저히)못|못(?:견디|버티|살)|(?:내가|나)없|사라지|사라졌|눈을?뜨|깨어나|다치게|상처를|살고싶|살기싫|사는게|짐이|포기하고|끝내고싶|태어나지|목숨|손목|목을매|목을맬|미래|아무도|존재|혼자|외로|무서|두려|지쳤|지쳐|끝|약을다|도와주|견딜|그만하고싶|희망이|(?:나|저)(?:자신)?(?:이|를)싫|밤을(?:어떻게)?넘|밧줄|소용|지친`,
    ),
    "zh-CN": any(
      r`死|自杀|自殺|自残|自伤|轻生|跳楼|跳下|跳河|跳桥|上吊|没(?:有)?意(?:思|义)|撑不(?:下去|住)|受不了|坚持不下去|没有我|消失|醒来|伤害|割|活着|活下去|不想(?:再)?活|绝望|累赘|放弃|生无可恋|结束(?:这)?一切|不想(?:再)?存在|没有?出生|吞药|未来|没(?:有)?人|不在了|存在|孤独|害怕|空虚|太累|好累|崩溃|再也|药|桥|救救|帮帮|难受|痛苦|没(?:有)?希望|讨厌(?:我)?自己|恨自己|熬过|熬不|绳子|有什么用|了结|弄伤|厌倦`,
    ),
  },
};
