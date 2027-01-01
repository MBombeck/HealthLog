/**
 * The two Turkish letters i, for text that is matched and not shown.
 *
 * Turkish has a dotted "i" with the capital "İ" and a dotless "ı" with the
 * capital "I". JavaScript's `toLowerCase()` and the `i` flag of a pattern know
 * only the English pair: "İLAÇ".toLowerCase() is "i̇laç" with a combining dot,
 * "KIRMIZI".toLowerCase() is "kirmizi", and /ilaç/i does not match "İlaç".
 * Unicode decomposition does not help either, "ı" has none.
 *
 * So a matcher treats all four as one letter. Text on a screen keeps its own:
 * that is CSS with the page's `lang`, or `toLocaleUpperCase(locale)`.
 *
 * Client-safe, no imports.
 */

/** "İ" lower-cased leaves "i" and a combining dot above. */
const DOTTED = /i\u0307/gu;
const TURKISH_I = /[ıİ]/gu;

/** Every Turkish i as the plain "i". Keeps the length of composed text. */
export function foldTurkishI(raw: string): string {
  return raw.replace(DOTTED, "i").replace(TURKISH_I, "i");
}

/** Lower case for a comparison: `toLowerCase()` with one letter i. */
export function lowerForMatch(raw: string): string {
  return foldTurkishI(raw.toLowerCase());
}

/**
 * A pattern source in which every "i" and "ı" matches all four letters, under
 * the `i` flag. For banks of Turkish words, so the text itself stays as it is.
 */
export function anyTurkishI(source: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") {
      out += ch + (source[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (ch === "[" && !inClass) inClass = true;
    else if (ch === "]" && inClass) inClass = false;
    if (ch === "i" || ch === "ı") {
      out += inClass ? "iıİ" : "[iıİ]";
      continue;
    }
    out += ch;
  }
  return out;
}
