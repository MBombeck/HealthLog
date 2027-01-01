/** What a person types to the bot in words: a greeting, or "taken <name>". */
import { textEquals } from "@/lib/db-like";
import { resolveIntlLocale } from "@/lib/format-locale";
import { capitalise } from "@/lib/i18n/capitalise";
import type { Locale } from "@/lib/i18n/config";
import { lowerForMatch } from "@/lib/i18n/turkish-i";
import {
  findTelegramDoseMedication,
  listTelegramDoseMedications,
} from "@/lib/telegram-dose-medications";

/**
 * "genommen <name>" (DE), "taken <name>" (EN) and "aldım <name>" (TR, also
 * typed "aldim" or "ALDIM"), regardless of the person's UI locale.
 */
export const INTAKE_KEYWORD = /^(?:genommen|taken|ald[ıi]m)(?!\p{L})/iu;

/** The greeting as typed, with one capital in front. */
export function greetingReply(text: string, locale: Locale): string {
  return capitalise(text.toLocaleLowerCase(resolveIntlLocale(locale)), locale);
}

/** The one medication a typed name means, or null. */
export async function medicationNamed(
  user: { id: string; timezone: string | null },
  name: string,
): Promise<string | null> {
  const where = { name: textEquals(name) };
  const med = await findTelegramDoseMedication(user.id, user.timezone, where);
  if (med) return med.id;
  // Postgres does not see "İ" and "i", or "ı" and "I", as one letter.
  const all = await listTelegramDoseMedications(user.id, user.timezone);
  const named = all.filter(
    (m) => lowerForMatch(m.name) === lowerForMatch(name),
  );
  return named.length === 1 ? named[0].id : null;
}
