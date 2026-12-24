/**
 * Spelling-level comparison of lab units.
 *
 * A reading may only be stored under a marker whose unit it actually is in, so
 * the write paths compare the unit a reading arrives with against the unit the
 * marker is tracked in. This module answers one narrow question: are these two
 * strings the same unit written two ways?
 *
 * It resolves spelling, never magnitude. Two spellings are treated as equal
 * only where no reading of either could mean a different quantity:
 *
 *   - whitespace around the slash (`mg / dL`),
 *   - the micro prefix (`µg/L`, `μg/L` with the Greek mu, `ug/L`, `mcg/L`),
 *   - the case of the litre in the denominator (`mmol/l`, `mg/dl`, `mg/DL`),
 *     also before a bracketed qualifier (`ng/ml (FEU)`),
 *   - an asterisk or raised digits for the caret in a power of ten (`10*9/L`
 *     and `10⁹/L` are `10^9/L`),
 *   - a unit printed entirely in capitals (`MG/DL`, `MMOL/L`), but only for the
 *     short list of units where capitals cannot denote another real unit.
 *
 * Case is otherwise significant, on purpose. `mIU/L` and `MIU/L` differ by a
 * factor of a billion (a lone capital M is mega, a lowercase m is milli), and
 * `g/L` (grams) is not `G/L` (the 10^9/L of a blood count). A unit this module
 * does not recognise is compared exactly, so an unfamiliar spelling surfaces as
 * a mismatch rather than being guessed at.
 *
 * A lab's note that a value was calculated rather than measured (`g/dL
 * (calc)`, `(berechnet)`) is not part of the unit and is dropped first; see
 * `withoutLabUnitAnnotation`.
 *
 * Pure and dependency-free.
 */

/**
 * A trailing note in brackets that says the lab calculated the value. Some
 * reports print it in the unit column, and a read that copies the column
 * verbatim then minted a marker in "g/dL (calc)", which refused the next
 * report's plain "g/dL". Only these words are dropped, so a bracket that
 * carries meaning stays and still surfaces as a mismatch.
 */
const CALCULATED_NOTE =
  /\s*\((?:calc\.?|calculated|computed|berechnet|ber\.?)\)\s*$/i;

/**
 * The unit without a trailing calculated-value note, trimmed: `g/dL (calc)`
 * reads `g/dL`, and a unit that was only the note reads `""`.
 */
export function withoutLabUnitAnnotation(raw: string): string {
  return raw.replace(CALCULATED_NOTE, "").trim();
}

/** Units that may be recognised when printed entirely in capitals. */
const SHOUTED_UNITS: ReadonlyMap<string, string> = new Map(
  [
    "mg/dL",
    "g/dL",
    "ng/dL",
    "µg/dL",
    "mmol/L",
    "µmol/L",
    "nmol/L",
    "pmol/L",
    "ng/mL",
    "pg/mL",
    "µg/L",
    "mEq/L",
    "IU/L",
    "U/L",
    "fL",
  ].map((unit) => [unit.toLowerCase(), unit]),
);

const SUPERSCRIPT_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const MICRO_SIGNS = /[µμ]/g;
/** What may follow a spelled-out micro prefix: g, mol, IU, U, L, kat, Eq. */
const MICRO_BEFORE = "(?=g|mol|IU|U|L|l|kat|Eq|eq)";
const MICRO_BEFORE_LOWER = "(?=g|mol|iu|u|l|kat|eq)";

function foldSpacing(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*\/\s*/g, "/");
}

function foldMicro(text: string, lookahead: string): string {
  const unified = text.replace(MICRO_SIGNS, "µ");
  // A spelled-out prefix counts only at the start of the unit or straight after
  // a slash, and only in front of a unit that takes it. `u/L` (enzyme units)
  // and `U/L` therefore stay as they are.
  const prefix = new RegExp(`(^|/)(?:u|mc)${lookahead}`, "g");
  return unified.replace(prefix, "$1µ");
}

/**
 * `/l`, `/dl`, `/ml`, `/µl` in any case → `/L`, `/dL`, `/mL`, `/µL`, also in
 * front of a bracketed qualifier (`ng/ml (FEU)` reads `ng/mL (FEU)`). The
 * qualifier itself is compared as written.
 */
function foldLitre(text: string): string {
  return text.replace(
    /\/([dmµ]?)l(?=$| \([^()]*\)$)/i,
    (_, prefix: string) => `/${prefix.toLowerCase()}L`,
  );
}

/**
 * A power of ten written with an asterisk, as some lab systems print it
 * (`10*9/L`, UCUM's own spelling), reads with a caret: `10^9/L`. Only a `10`
 * that starts the unit (or follows an `x`) and is followed by digits is
 * touched, so no other unit changes. Raised digits (`10³/µL`) read the same;
 * `mm³` does not start with a `10` and stays.
 */
function foldPowerOfTen(text: string): string {
  return text
    .replace(/^(x?)10\*(\d+)/i, "$110^$2")
    .replace(
      /^(x ?)?10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/i,
      (_, x: string | undefined, raised: string) =>
        `${x ?? ""}10^${[...raised].map((c) => (c === "⁻" ? "-" : SUPERSCRIPT_DIGITS.indexOf(c))).join("")}`,
    );
}

/**
 * The comparison form of a lab unit: the same string for every spelling that
 * means the same thing, and the (trimmed) string itself otherwise.
 */
export function normaliseLabUnit(raw: string): string {
  const spaced = foldSpacing(withoutLabUnitAnnotation(raw));

  const hasLowercase = /[a-zµμ]/.test(spaced);
  const hasUppercase = /[A-Z]/.test(spaced);
  if (hasUppercase && !hasLowercase) {
    const lowered = foldMicro(spaced.toLowerCase(), MICRO_BEFORE_LOWER);
    const known = SHOUTED_UNITS.get(lowered);
    if (known) return known;
  }

  return foldLitre(foldMicro(foldPowerOfTen(spaced), MICRO_BEFORE));
}

/**
 * The comparison form without the case that `normaliseLabUnit` keeps, for a
 * unit printed beside a value whose unit is already known: a range in "u/l"
 * belongs to a reading in "U/L". Never enough to file a value under a marker.
 */
export function looseLabUnit(raw: string): string {
  return normaliseLabUnit(raw).replace(/\s+/g, "").toLowerCase();
}

/** Whether two strings name the same lab unit (see the module comment). */
export function sameLabUnit(a: string, b: string): boolean {
  return normaliseLabUnit(a) === normaliseLabUnit(b);
}
