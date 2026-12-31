import { EMERGENCY_NUMBERS } from "@/lib/mental-health/crisis-resources";

/**
 * "Call 112", "the emergency number is 112", at most two words between and
 * none that makes it the reader's own figure ("call your pulse 112").
 */
const BEFORE = new RegExp(
  String.raw`(?<!\p{L})(?:${[
    "call(?:ing)?|dial|ring|phone|emergency (?:number|services|line)",
    "ruf(?:e|en|t)?|anrufen|wähl(?:e|en|t)?|notruf(?:nummer)?",
    "appel(?:le|ez|er)|compos(?:e|ez|er)|urgences?|contact(?:e|ez|er)",
    "llam(?:a|e|ar|en)|marc(?:a|ar)|marque|emergencias?",
    "chiam(?:a|ate|are|i)|compon(?:i|ete|ere)|emergenza",
    "(?:za)?dzwoń(?:cie)?|zadzwonić|alarmow[yae]",
    "bel(?:len)?|noodnummer|alarmnummer",
    "lig(?:a|ar|ue|uem)|disque|disca(?:r)?|emergências?",
    "(?:по)?звони(?:те|ть)?|вызов(?:и|ите)|вызыва(?:й|йте|ть)|набер(?:и|ите)|скор(?:ую|ой|ая)",
    "acil|ara(?:yın|yınız)?",
  ].join(
    "|",
  )})(?: (?!(?:your|deine?|ihre?|votre|ton|tu|su|tuo|tua|je|jouw|uw|seu|sua|ваш|твой|tw[oó]j)(?!\p{L}))\p{L}+){0,2}[ :(]+$|(?:拨打?|打|呼叫|急救(?:电话)?)[ :：]*$|(?:응급|긴급)[^.]{0,6}$`,
  "iu",
);

/** "119에 전화", "112'yi arayın", "112 anrufen". */
const AFTER =
  /^(?:에|로|번(?:으로|에)?)[^.]{0,6}(?:전화|신고|연락)|^(?:['’]\p{L}+)?(?: \p{L}+)?(?: ara(?:yın|yınız)?| (?:anrufen|wählen|bellen))(?!\p{L})/iu;

/** The second of two: "call 112 or 911". */
const OTHER =
  /(\d{3})(?: (?:or|oder|ou|o|lub|albo|of|или|veya) |\/|또는|或)$/iu;

/**
 * Whether the figure at `start` is an emergency number somebody is told to
 * call. It is no value of the record, so the check for invented figures must
 * not blank it: "Call […] now" helps nobody. "Your pulse is 112" stays one.
 */
export function isEmergencyCall(prose: string, start: number): boolean {
  const number =
    /^\d+(?![\d.,]\d| ?(?:m?g|kg|ml|mcg|µg|iu|ie|bpm|mm|%|°|\/ ?\d{1,2}(?!\d)))/iu.exec(
      prose.slice(start),
    )?.[0];
  if (!number || !EMERGENCY_NUMBERS.has(number)) return false;
  const before = prose.slice(Math.max(0, start - 60), start);
  if (BEFORE.test(before)) return true;
  if (AFTER.test(prose.slice(start + number.length))) return true;
  const other = OTHER.exec(before);
  return other !== null && isEmergencyCall(prose, start - other[0].length);
}
