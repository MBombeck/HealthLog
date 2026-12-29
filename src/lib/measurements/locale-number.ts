/** Reading one typed or imported number. Import-free: every number field loads it. */
export type DecimalMark = "dot" | "comma";

export type NumberResult =
  | { ok: true; value: number }
  | { ok: false; reason: "invalid_number" | "ambiguous_number" };

/**
 * A number written with the file's decimal mark. Grouping separators are
 * accepted only in the unmistakable form (`1.234,5` with a comma mark,
 * `1,234.5` with a dot mark). A lone grouping-shaped number in the other
 * convention (`1,234` in a dot file, `1.234` in a comma file) is ambiguous:
 * it is a thousand and something in one country and one point something in
 * the next, and lab values live exactly in that range.
 */
export function parseLocaleNumber(
  raw: string,
  mark: DecimalMark,
): NumberResult {
  let s = raw.trim().replace(/[   ]/g, "");
  let sign = 1;
  if (s.startsWith("-") || s.startsWith("−")) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s)) return { ok: false, reason: "invalid_number" };
  const dec = mark === "comma" ? "," : ".";
  const grp = mark === "comma" ? "." : ",";
  const e = (c: string) => `\\${c}`;
  const read = (digits: string) => {
    const value = sign * Number(digits);
    return Number.isFinite(value)
      ? ({ ok: true, value } as const)
      : ({ ok: false, reason: "invalid_number" } as const);
  };

  // Only the file's own decimal mark, at most once.
  if (new RegExp(`^(\\d+(${e(dec)}\\d+)?|${e(dec)}\\d+)$`).test(s)) {
    return read(s.replace(dec, "."));
  }
  // Grouped in the file's own convention: 1,234,567 / 1,234.5 (dot file).
  if (new RegExp(`^\\d{1,3}(${e(grp)}\\d{3})+(${e(dec)}\\d+)?$`).test(s)) {
    const groups = s.split(grp).length - 1;
    // One group and no decimal part reads as the other convention's decimal
    // too (1,234 = one point two three four in a comma country).
    if (groups === 1 && !s.includes(dec)) {
      return { ok: false, reason: "ambiguous_number" };
    }
    return read(s.split(grp).join("").replace(dec, "."));
  }
  // One mark of the other convention with not exactly three digits after it
  // can only be a decimal mark (5,4 in a dot file, 5.4 in a comma file).
  const other = new RegExp(`^\\d+${e(grp)}(\\d+)$`).exec(s);
  if (other) {
    if (other[1].length === 3) return { ok: false, reason: "ambiguous_number" };
    return read(s.replace(grp, "."));
  }
  return { ok: false, reason: "invalid_number" };
}
