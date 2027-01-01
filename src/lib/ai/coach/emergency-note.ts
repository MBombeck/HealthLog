import { instructionLocale } from "@/lib/ai/prompts/output-language";
import type { Locale } from "@/lib/i18n/config";

import { MARK, type EmergencyHelp } from "./emergency-number";

/** What a chat's system prompt says about the emergency number. */
export function emergencyNote(
  locale: Locale,
  help: Pick<EmergencyHelp, "number">,
): string {
  const german = instructionLocale(locale) === "de";
  if (!help.number) {
    return german
      ? `NOTRUFNUMMER
In welchem Land die Person ist, ist nicht bekannt. Nennst du bei einem akuten Warnzeichen den Notruf, schreibe in der Sprache deiner Antwort "die örtliche Notrufnummer" und keine Ziffern. Bei einer Vergiftung oder zu viel von einem Medikament, auch aus Versehen und auch bei einem Kind, nenne beides: die örtliche Notrufnummer und die Giftnotrufzentrale des Landes, diese ohne Telefonnummer.`
      : `EMERGENCY NUMBER
The person's country is not known. When you point to emergency services for an acute red flag, write "your local emergency number" in the language of your answer, and no digits. For a poisoning or too much of a medicine, by accident and in a child too, name both: the local emergency number and the poison centre of their country, the latter without a phone number.`;
  }
  return german
    ? `NOTRUFNUMMER
Nennst du bei einem akuten Warnzeichen den Notruf, schreibe anstelle der Nummer genau ${MARK}, unverändert und in jeder Sprache gleich, zum Beispiel "Ruf jetzt den Notruf ${MARK}". Die App setzt dort die Nummer des Landes ein. Eine Nummer, die du selbst schreibst, wird entfernt. Sagt die Person, dass sie in einem anderen Land ist, lass ${MARK} weg und verweise auf den Notruf dort. Bei einer Vergiftung oder zu viel von einem Medikament, auch aus Versehen und auch bei einem Kind, nenne beides: den Notruf ${MARK} und die Giftnotrufzentrale des Landes, diese ohne Telefonnummer. Verwende ${MARK} sonst nirgends.`
    : `EMERGENCY NUMBER
When you point to emergency services for an acute red flag, write exactly ${MARK} in place of the number, unchanged and the same in every language, for example "Call ${MARK} now". The app puts the number of the country there. A number you write yourself is removed. If the person says they are in another country, leave ${MARK} out and point to the emergency number there. For a poisoning or too much of a medicine, by accident and in a child too, name both: the emergency number ${MARK} and the poison centre of their country, the latter without a phone number. Use ${MARK} nowhere else.`;
}
