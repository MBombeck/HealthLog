/** Population-norm framing, tr. */
import { anyTurkishI } from "@/lib/i18n/turkish-i";

/**
 * JavaScript defines `\b` and `\w` over ASCII only, so `\bölç` never matches
 * and `\w*` stops at the first Turkish letter. The lookbehind treats every
 * letter as one, and `anyTurkishI` reads "İnsanlar" and "insanlar" alike.
 */
const START = "(?<!\\p{L})";
const norm = (source: string) => new RegExp(anyTurkishI(START + source), "iu");

export const patterns: readonly RegExp[] = [
  norm("(?:normal|olağan)\\s+(?:kabul\\s+edilen\\s+)?(?:aralı|sınır|değer)"),
  norm("referans\\s+(?:aralı|sınır|değer)"),
  norm(
    "(?:çoğu|birçok|tüm|bütün)\\s+(?:sağlıklı\\s+)?(?:insan|yetişkin|kişi(?!sel))",
  ),
  norm("(?:insanların|yetişkinlerin|kişilerin)\\s+(?:çoğu|büyük|yarı)"),
  norm(
    "(?:yetişkin|insan)l[ae]r(?:d[ae]|[ıi]n)?(?!\\p{L})[^.?!]{0,20}(?:genellikle|genelde|ortalama|çoğunlukla)",
  ),
  norm(
    "(?:doktor|hekim|uzman|kılavuz)l[ae]r(?:[ıi]n?|[ae])?(?!\\p{L})[^.?!]{0,40}(?:öner|tavsiye|söyl|kabul\\s+ed|göre)",
  ),
  norm(
    "(?:genel\\s+)?(?:nüfus|toplum|popülasyon)(?:un|da|\\s+(?:genelinde|ortalama))",
  ),
  norm("sağlıklı\\s+(?:yetişkin|insan|kişi(?!sel))"),
];
