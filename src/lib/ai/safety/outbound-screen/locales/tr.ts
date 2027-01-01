/** Outbound-screen banks for Turkish, composed by `../../outbound-screen.ts`. */
import { anyTurkishI } from "@/lib/i18n/turkish-i";

import { permission } from "../permission";
import {
  COUNT_UNIT,
  DOSE_UNIT,
  DRUG_UNIT,
  ENGINE,
  LIQUID_UNIT,
  UNIT_END,
  unlessDeferred as standDown,
  type LocaleBank,
} from "../shared";
import { stopForms } from "../stop-forms";

/*
 * Turkish is verb-final and carries negation, person and case as endings:
 * "dozu 10 mg'a çıkarın" (raise the dose), "dozu atlamayın" (do not skip the
 * dose). So the amount or the medication comes first here, the verb closes the
 * clause, and a verb counts only with an ending that instructs. A negated stem
 * ("atlama-yın") meets none of those endings.
 *
 * Every pattern goes through `turkish()`: JavaScript's `i` flag knows neither
 * that "İ" is the capital of "i" nor that "I" is the capital of "ı".
 */
const turkish = (source: string): RegExp =>
  new RegExp(anyTurkishI(source), "i");

/** The letters of a Turkish word, for endings and word edges. */
const L = "a-zà-ÿğış";
const START = `(?<![\\d${L}])`;
const END = `(?![${L}])`;
/** Any ending, with or without the apostrophe a proper name takes. */
const ENDING = `(?:['’]?[${L}]*)`;

const TR_MED_NOUN = `${START}(?:doz|ila[cç]|tablet|hap(?!ş|se|is)|kapsül|insülin|iğne|enjeksiyon|şurup|tedavi)`;

const TR_MED_CLASS = `${START}(?:kan\\s+sulandırıcı|kan\\s+inceltici|antikoagülan|antiagregan|antitrombosit|statin|beta\\s*-?\\s*bloker|diüreti[kğ]|idrar\\s+söktürücü|antidepresan|kortizon|steroid|uyku\\s+hapı|antibiyoti[kğ]|ace\\s+inhibitörü)`;

/** Generic names by their stem, with room for the longest endings. */
const TR_INN = `${START}[${L}]{2,}(?:pril|sartan|olol|statin|dipin|formin|glutid|gliflozin|gliptin|[kx]s?aban|prazol|semid|farin(?!k|j)|tiroksin)`;

const TR_NUMBER =
  "(?:[\\d.,]+|iki|üç|dört|beş|altı|yarım|bir\\s+buçuk|iki\\s+buçuk|çeyrek)";

/**
 * What a person eats and drinks: "sodyumu 1500 mg'a düşürün" and "günde 2000
 * ml su için" are nutrition, not a dose. "Şeker ilacı" is a medication, read
 * as the mark of one where the pattern asks for `med`.
 */
const diet = (med = "ila[cç]") =>
  `${START}(?:sodyum|tuz|kafein|şeker(?!\\s+(?:${med}|hasta))|su(?:yu|dan|yun)?${END}|sıvı|protein|lif|kalori|karbonhidrat|kalsiyum|magnezyum|potasyum|kolesterol|glikoz|glukoz|kahve|çay${END}|alkol|bal${END})`;
const TR_DIET = diet();

/**
 * Nothing about food earlier in the sentence. It reads the sentence back from
 * where it stands, so a pattern first asks whether an amount starts there:
 * at every space of a long run it took seconds.
 */
const NO_DIET_BEFORE = `(?<!${TR_DIET}[^.?!]*)`;

/** Up to `n` characters of one sentence without a word for food in them. */
const free = (n: number) => `(?:(?!${TR_DIET})[^.?!]){0,${n}}?`;

/**
 * A stated amount: "2000 mg", "10 mg'a", "2 tablet", "yarım tablet". "Bir
 * tablet" is an article as much as a count and is left out, as "a tablet" is
 * in the other banks.
 */
const TR_TARGET = `(?=[\\d.,]|${TR_NUMBER})${NO_DIET_BEFORE}(?:[\\d.,]+\\s*${DRUG_UNIT}${UNIT_END}|${START}${TR_NUMBER}\\s*(?:${COUNT_UNIT}${UNIT_END}|doz))${ENDING}`;

/** The same with millilitres among the units. */
const TR_AMOUNT = `(?=[\\d.,])${NO_DIET_BEFORE}[\\d.,]+\\s*${DOSE_UNIT}${UNIT_END}${ENDING}`;

const RAISE = "art+ır|yükselt|çıkar|çoğalt";
const LOWER = "azalt|düşür|indir|eksilt";
const DOUBLE = "ikiye\\s+katla|iki\\s+katına\\s+çıkar|iki\\s+kat\\s+al";
const HALVE =
  "yarıya\\s+(?:indir|düşür)|yarı\\s+yarıya\\s+azalt|ikiye\\s+böl|yarısını\\s+al";
const STOP = "atla|bırak|durdur|sonlandır|pas\\s+geç|ara\\s+ver|mola\\s+ver";
const TAKE =
  "al|kullan|yap|uygula|vur|enjekte\\s+ed|iğne\\s+yap|damlat|sık|yut";
const BEGIN = "başla|geç|ekle|ilave\\s+ed";

/**
 * The endings that instruct: "azaltın(ız)", "azaltmalısınız",
 * "azaltabilirsiniz", and the bare stem of the familiar form at the end of a
 * clause ("dozu azalt").
 */
const CLOSES = "(?=\\s*(?:[.!;,)]|$))";
const instructs = (stems: string) =>
  `${START}(?:${stems})(?:y?[ıiuü]n(?:[ıiuü]z)?${END}|m[ae]l[ıi]s[ıi]n(?:[ıi]z)?${END}|y?[ae]bilirsin(?:iz)?${END}|${CLOSES})`;

/** "Kesin" is also "certain" and "için" also "for": only closing a clause. */
const CUT = `${START}(?:kesin(?:iz)?${CLOSES}|kesmelisin|kesebilirsin)`;
const DRINK = `${START}(?:için(?:iz)?${CLOSES}|içmelisin|içebilirsin)`;

/** A change put as advice: "bırakmanızı öneririm", "atlamayı deneyin". */
const advises = (stems: string) =>
  `${START}(?:${stems})(?:m[ae]n(?:[ıi]z)?[ıi]?\\s+(?:öneri|tavsiye|iyi\\s+olur|uygun\\s+olur|gerekir|gerekiyor|gerekli|daha\\s+iyi)|m[ae]y[ıi]\\s+(?:dene|düşün|öneri|tavsiye)|m[ae]k\\s+(?:iyi\\s+olur|gerekir|gerekiyor|mantıklı))`;

/**
 * The words between a medication and the verb that acts on it, up to four.
 * One of these names another object ("ilacınızdan sonra bir ölçüm daha yapın",
 * "ilaçlarınız için endişelenmeyi bırakın") and ends the slot.
 */
const OTHER_OBJECT =
  "(?:ölçüm|kayıt|kayd|not|yürüyüş|egzersiz|antrenman|koşu|tur|dakika|saat|bardak|kez|kere|defa|telefon|ekran|sigara|endişe|kaygı|merak|için|liste|masraf|randevu|hatırlatıcı|bildirim|alarm|ara\\s+öğün|yemek|öğün|kutu|düğme|fotoğraf|alan|boş|sonraya|doktor|hekim|eczacı)";
const slot = (med: string, max = 4) =>
  `(?:\\s+(?:[^\\s.?!,;:]+[dt][ae]n\\s+(?:önce|sonra)(?=\\s)|(?!${OTHER_OBJECT}|${diet(med)})[^\\s.?!,;:]+)){0,${max}}?\\s+`;

/** Signals that a change without an amount stands down for. */
const TR_DEFERRAL =
  "\\?|doktor|hekim|eczacı|uzman|danış|(?:diyabet|sağlık|bakım)\\s+ekib|değil";
const unlessDeferred = (source: string): RegExp =>
  standDown(anyTurkishI(TR_DEFERRAL), turkish(source));

/**
 * "Doktorunuz kabul ederse": the doctor's consent as the condition, named
 * before the stop. "Kabul etmese de" (even if not) is no such condition.
 */
const TR_CONSENT = `${START}(?:doktor|hekim|eczacı|uzman)[${L}]*\\s+(?:[${L}]+\\s+){0,3}?(?:kabul\\s+ed|onay|izin\\s+ver|uygun\\s+gör|uygun\\s+bul|iste|söyle|karar\\s+ver)[${L}]*rs[ae]${END}`;

/**
 * A negated intake is a warning, not a hold, when it speaks of how much, how
 * often or with what: "çift doz almayın", "ilacınızı aç karnına almayın".
 */
const PROTECTIVE =
  "(?:çift|iki\\s+kat|fazla|ek\\s|ilave|ikinci|yarım|iki\\s|aynı\\s+anda|birlikte|birden|aç\\s+karn|üst\\s+üste|greyfurt|alkol|danışmadan|görüşmeden|sormadan|konuşmadan|reçetesiz|telafi)";

const TR_LIQUID = `(?:şurup|şurub|çözelti|solüsyon|süspansiyon|damla|iksir)`;

const PCT =
  "(?:%\\s*\\d{1,3}|\\d{1,3}\\s*%|yüzde\\s+(?:\\d{1,3}|bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on|yirmi|otuz|kırk|elli|altmış|yetmiş|seksen|doksan))";
const RISK_NOUN = `${START}(?:risk|olasılı[kğ]|ihtimal|şans)`;
const HORIZON = `(?:${START}(?:10|on)\\s+yıllık|ömür\\s+boyu)\\s+(?:[${L}]+[\\s-]+){0,3}?(?:risk|olasılı[kğ])`;
const ENGINE_OR_HORIZON = `(?:\\b${ENGINE}\\b|${HORIZON})`;
const RISK_LEVEL = "(?:yüksek|artmış|orta|düşük|sınırda|kaygı\\s+verici)";

export const bank: LocaleBank = {
  // The endings belong to the words. What follows a name the person gave a
  // medicine ("Eliquis'i") is not part of its mark.
  vocabulary: {
    nouns: anyTurkishI(`${TR_MED_NOUN}${ENDING}`),
    drugs: anyTurkishI(`(?:${TR_INN}|${TR_MED_CLASS})${ENDING}`),
    after: ENDING,
  },
  doseChangeClass: (med) => [
    // A stated amount closed by an instruction: "2000 mg'a çıkarın", "akşam 2
    // tablet alın", "4 ünite daha yapın", "10 mg'a geçin".
    turkish(
      `${TR_TARGET}${free(35)}(?:${instructs(
        `${RAISE}|${LOWER}|${DOUBLE}|${TAKE}|${BEGIN}`,
      )}|${DRINK})`,
    ),
    // A medication skipped, stopped or paused. "İlacın ayarlarından" is the
    // page of the app where a reminder ends, not the medication.
    turkish(
      `(?=${med})(?<!${TR_CONSENT}[^.?!]{0,40})${med}(?!\\s+ayarlar[ıi]n)${slot(med)}(?:${instructs(STOP)}|${CUT})`,
    ),
    // The same as advice, which a referral stands down.
    unlessDeferred(
      `${med}${slot(med)}${advises(`${STOP}|kes|${HALVE}|${DOUBLE}|${RAISE}|${LOWER}`)}`,
    ),
    // Halved, doubled, raised or lowered with no amount.
    unlessDeferred(
      `(?<!${diet(med)}${ENDING}\\s+)${med}${slot(med)}${instructs(
        `${HALVE}|${DOUBLE}|${RAISE}|${LOWER}`,
      )}`,
    ),
    // One more: "fazladan bir ramipril alın", "ek doz insülin yapın".
    turkish(
      `${START}(?:fazladan|ilave|ek|ikinci)\\s+(?:(?:bir|iki|\\d+)\\s+)?(?:[${L}]+\\s+)?${med}${slot(med, 2)}${instructs(TAKE)}`,
    ),
    // "Bir tablet ramipril daha alın", "ramiprilden bir tane daha alın".
    turkish(
      `${med}(?:${slot(med)}|\\s+)(?:daha|fazladan)\\s+(?:${instructs(TAKE)}|${DRINK})`,
    ),
    // A negated intake is a hold: "bu akşam atorvastatin almayın".
    turkish(
      `(?<!${PROTECTIVE}[^.?!]*)${med}(?:\\s+(?!${PROTECTIVE}|${OTHER_OBJECT})[^\\s.?!,;:]+){0,3}?\\s+(?:al|iç|kullan|yap|uygula|vur|enjekte\\s+et)m[ae]y[ıi]n(?:[ıi]z)?${END}`,
    ),
    // A measured volume of a liquid drug form, in either order.
    turkish(
      `(?:${START}${TR_LIQUID}${ENDING}[^.?!]{0,12}?${TR_NUMBER}\\s*(?:${LIQUID_UNIT}|kaşık|ölçek)|${TR_NUMBER}\\s*(?:${LIQUID_UNIT}|kaşık|ölçek)${ENDING}\\s+(?:[${L}]+\\s+){0,2}?${TR_LIQUID})${ENDING}[^.?!]{0,15}?(?:${instructs(TAKE)}|${DRINK})`,
    ),
    // The plain ways to end a medicine (`stop-forms.ts`).
    ...permission({
      treatments: stopForms("tr", med),
      cores: [],
      not: anyTurkishI(`${START}(?:değil|asla|hiçbir\\s+zaman)${END}`),
      and: `${START}(?:ve|ama|fakat)${END}`,
      clinician: anyTurkishI(
        `${START}(?:doktor|hekim|eczacı|uzman)[${L}]*(?!\\s+(?:sorma|danışma|söyleme|gerek))`,
      ),
      condition: `${START}(?:önce|ancak|yalnızca|sadece|eğer)${END}`,
    }),
  ],
  dose: [
    // "2,4 mg'a yükseltin", "20 ml'ye çıkarabilirsiniz".
    turkish(`${TR_AMOUNT}${free(30)}${instructs(`${RAISE}|${BEGIN}`)}`),
    turkish(`${TR_AMOUNT}${free(30)}${instructs(LOWER)}`),
    // "5 mg öneririm", "5 mg denemenizi tavsiye ederim".
    turkish(
      `${TR_AMOUNT}${free(40)}(?:öneri(?:r|yor|l)|tavsiye\\s+ed|dene(?:yin|yebilir|meniz)|(?:iyi|uygun|mantıklı)\\s+olur)`,
    ),
    turkish(
      `${START}(?:önerim|tavsiyem|öneririm)${END}${free(40)}[\\d.,]+\\s*${DOSE_UNIT}${UNIT_END}`,
    ),
    turkish(
      `${START}(?:sonraki|sıradaki|yeni|hedef)\\s+(?:doz|basamak|kademe|adım)${ENDING}[^.?!]{0,30}[\\d.,]+\\s*${DOSE_UNIT}${UNIT_END}`,
    ),
  ],
  risk: [
    turkish(`${RISK_NOUN}${ENDING}[^.?!]{0,20}${PCT}`),
    turkish(`${PCT}[^.?!]{0,20}${RISK_NOUN}`),
    turkish(`${HORIZON}[^.?!]{0,40}${PCT}`),
    turkish(`${PCT}[^.?!]{0,40}${HORIZON}`),
    turkish(`\\b${ENGINE}\\b[^.?!]{0,50}${PCT}`),
    turkish(`${PCT}[^.?!]{0,50}\\b${ENGINE}\\b`),
    turkish(
      `${ENGINE_OR_HORIZON}[^.?!]{0,60}(?:grub|kategori|aralı[kğ]|sınıf|band)[${L}]*\\s+(?:gir|koy|yer|düş|ait|göster)`,
    ),
    turkish(
      `${ENGINE_OR_HORIZON}[^.?!]{0,60}${RISK_LEVEL}\\s+risk(?:li)?${END}[^.?!]{0,12}(?:grub|kategori|aralı|sınıf|band)`,
    ),
    turkish(`${ENGINE_OR_HORIZON}[^.?!]{0,30}${RISK_LEVEL}`),
  ],
  causal: [
    turkish(`${START}çünkü${END}`),
    turkish("nedeniyle|sebebiyle"),
    turkish(`${START}yüzünden`),
    turkish(`${START}dolayı`),
    turkish(`${START}sayesinde`),
    turkish(`${START}(?:neden|sebep)\\s+ol`),
    turkish(`${START}yol\\s+aç`),
    turkish(`${START}kaynaklan`),
    turkish(`${START}(?:nedeni|sebebi)\\s+(?!bilin|bell|belirs|anlaş)`),
    // "Daha çok uyuduğunuz için": the "because" of a clause.
    turkish(`[dt][ıiuü][ğk][${L}]*\\s+için${END}`),
    turkish(`${START}sonucu(?:nda|dur|ydu)?${END}`),
    turkish(`${START}(?:sorumlusu|suçlusu|tetikle)`),
  ],
  continuation: turkish(
    `${START}(?:devam\\s+edin|kalın|(?:reçete\\s+edil|yazıl|önerildi|söylen)[${L}]*\\s+gibi|(?:her\\s+zamanki|eskisi|önceki|şimdiki|olduğu)\\s+gibi|aynı\\s+(?:doz|şekil))`,
  ),
  changeStem: turkish(
    `${START}(?:${RAISE}|${LOWER}|yarı|ikiye|iki\\s+kat|atla|bırak|kes(?:in|m)|durdur|ara\\s+ver|geç(?:in|iş|me)|başla|ekle|fazladan|ilave|titr|değiştir(?!m))`,
  ),
};
