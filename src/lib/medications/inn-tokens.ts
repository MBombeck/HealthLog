/**
 * Matching a hand-typed medication name against an active ingredient or a
 * trade name, token by whole token and independent of the national spelling.
 */
import { foldLabel } from "@/lib/i18n/fold-label";

/**
 * The spelling conventions national INN lists apply to one Latin stem, as a
 * closed rewrite set. Every rule below is an orthographic equivalence, never a
 * similarity heuristic: applied to BOTH the needle and the name, they make the
 * national spellings of ONE molecule converge, and leave two molecules apart.
 *
 *   ch/th/ph  digraphs the Romance and Slavic lists simplify
 *             (chlortalidone / clortalidone, levothyroxine / lewotyroksyna)
 *   x → ks    (doxazosin / doksazosyna)
 *   w → v     (valsartan / walsartan, carvedilol / karwedilol)
 *   y → i     (semaglutide / semaglutyd, ramipril / ramipryl)
 *   z → s     (gliclazide / gliklazyd, lisinopril / lizynopryl)
 *   c → k     (captopril / kaptopril, canagliflozin / kanagliflozyna)
 *   h → ∅     the leftover silent h (hydrochlorothiazide / idroclorotiazide)
 *
 * Order matters: the digraphs resolve before the single letters they contain,
 * and the silent-h drop is last so it cannot eat a digraph's h.
 *
 * A structurally distinct alternative exists and is preferred where the data
 * has it: `Medication.atcCode`. The WHO ATC class prefix is language-free by
 * construction and `resolveMedicationTargets` consults it FIRST. This fold is
 * the fallback for the (common) case of a hand-typed name with no ATC code.
 */
const INN_ORTHOGRAPHY: ReadonlyArray<readonly [RegExp, string]> = [
  [/ch/g, "k"],
  [/th/g, "t"],
  [/ph/g, "f"],
  [/x/g, "ks"],
  [/w/g, "v"],
  [/y/g, "i"],
  [/z/g, "s"],
  [/c/g, "k"],
  [/h/g, ""],
];

/**
 * The grammatical endings national lists attach to the Latin stem — `-um` is
 * the Latin nominative, the bare vowels are the Romance and Slavic forms
 * (metformina / metformine / amlodipino). Only ONE is stripped, and only when
 * a substantial stem is left: shortening a five-letter word to four turns a
 * closed drug list into a source of accidents.
 */
const INN_SUFFIXES: readonly string[] = ["um", "a", "e", "o"];
const INN_MIN_STEM = 6;

/** One already-folded token reduced to its INN stem. */
function innStem(token: string): string {
  let stem = token;
  for (const [pattern, replacement] of INN_ORTHOGRAPHY) {
    stem = stem.replace(pattern, replacement);
  }
  for (const suffix of INN_SUFFIXES) {
    if (stem.endsWith(suffix) && stem.length - suffix.length >= INN_MIN_STEM) {
      return stem.slice(0, -suffix.length);
    }
  }
  return stem;
}

/** A name or a needle as its sequence of INN stems. */
export function innTokens(text: string): string[] {
  return foldLabel(text)
    .split("_")
    .filter((token) => token !== "")
    .map(innStem);
}

/**
 * True when `nameTokens` contains `needleTokens` as a contiguous run of WHOLE
 * tokens. A needle that merely appears inside a longer token is not a hit —
 * the conservative-fail rule, unchanged: a German compound such as
 * "Metforminhydrochlorid" stays unknown rather than being guessed at.
 */
export function containsTokens(
  nameTokens: readonly string[],
  needleTokens: readonly string[],
): boolean {
  if (needleTokens.length === 0) return false;
  for (let i = 0; i + needleTokens.length <= nameTokens.length; i++) {
    let matched = true;
    for (let j = 0; j < needleTokens.length; j++) {
      if (nameTokens[i + j] !== needleTokens[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}
