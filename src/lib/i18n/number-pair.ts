/**
 * Two values of the same kind side by side, with the difference between
 * them. All three carry the same number of decimals ("84.5", "83.0",
 * "\u22121.5"), and the difference is that of the numbers as they read, so
 * nobody finds a sum that does not add up.
 */
export interface NumberPair {
  from: string;
  to: string;
  /** Beside each number, or "" when the number carries its own. */
  unit: string;
  /** Signed and with its unit; null when the two read the same. */
  difference: string | null;
}

export function numberPair(
  from: number,
  to: number,
  /** The most decimals this kind of value shows. */
  decimals: number,
  /** Words a number that already is rounded, with that many decimals. */
  format: (value: number, digits: number) => string,
  unit = "",
): NumberPair {
  const at = (value: number, digits: number) => {
    const scale = 10 ** digits;
    return Math.round(value * scale) / scale;
  };
  const [a, b] = [at(from, decimals), at(to, decimals)];
  let digits = 0;
  while (digits < decimals && (at(a, digits) !== a || at(b, digits) !== b)) {
    digits++;
  }
  const delta = at(b - a, digits);
  // The real minus sign, as wide as the plus.
  const sign = delta > 0 ? "+" : "\u2212";
  return {
    from: format(a, digits),
    to: format(b, digits),
    unit,
    difference:
      delta === 0
        ? null
        : `${sign}${format(Math.abs(delta), digits)}${unit ? ` ${unit}` : ""}`,
  };
}
