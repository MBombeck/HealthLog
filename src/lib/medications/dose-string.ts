/**
 * The one dose-string to mg parser.
 *
 * Accepts comma OR dot as decimal separator (maintainer note: the German
 * UI lets the user type "0,25 mg"). Trailing unit text after the
 * number is ignored — the parser only owns the numeric extraction.
 */

/**
 * Parse a dose string like "7.5 mg" → 7.5 or "0,25" → 0.25. Returns
 * `NaN` when the string carries no recognisable number (e.g. "as
 * needed") so callers can use `Number.isFinite` for the gate.
 */
export function parseDoseMg(input: string): number {
  if (!input) return Number.NaN;
  const match = input.match(/([0-9]+(?:[.,][0-9]+)?)/);
  if (!match) return Number.NaN;
  return Number.parseFloat(match[1].replace(",", "."));
}
