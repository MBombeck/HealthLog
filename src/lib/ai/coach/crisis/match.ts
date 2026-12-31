import { foldForMatch } from "@/lib/i18n/fold-for-match";
import type { Locale } from "@/lib/i18n/config";

/** Korean and Chinese are matched without word gaps, the others with them. */
export type Unspaced = Extract<Locale, "ko" | "zh-CN">;
export type Spaced = Exclude<Locale, Unspaced>;

/**
 * What one language contributes. `Record<Locale, …>` over it makes a new
 * language answer at typecheck.
 */
export interface PhraseBank {
  spaced: Record<Spaced, RegExp>;
  unspaced: Record<Unspaced, RegExp>;
}

/**
 * One pattern out of `parts`. `~` stands for up to three words in between.
 * The spaced message arrives folded (lower case, no accents) with single
 * spaces and no punctuation.
 */
export function any(...parts: string[]): RegExp {
  return new RegExp(
    parts.join("|").replaceAll("~", String.raw`(?:\S+ ){0,3}`),
    "u",
  );
}

/** The same, but only in a message that also holds one of `words`. */
export function anyBeside(words: string, ...parts: string[]): RegExp {
  return new RegExp(
    String.raw`^(?=.*\b(?:${words})\b)(?=.*(?:${any(...parts).source}))`,
    "u",
  );
}

/** Whether any language of the bank matches, whatever the account speaks. */
export function bankMatches(bank: PhraseBank, message: string): boolean {
  const spaced = foldForMatch(message)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const unspaced = message
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, "");
  return (
    Object.values(bank.spaced).some((p) => p.test(spaced)) ||
    Object.values(bank.unspaced).some((p) => p.test(unspaced))
  );
}
