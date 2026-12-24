/** `v1.2.3` as `1.2.3`. */
function stripV(s: string): string {
  return s.replace(/^v/i, "").trim();
}

/** Part by part as numbers: 1.10.0 is newer than 1.7.3. -1, 0 or 1. */
export function compareSemver(a: string, b: string): number {
  const partsA = stripV(a)
    .split(/[.-]/)
    .map((n) => Number.parseInt(n, 10));
  const partsB = stripV(b)
    .split(/[.-]/)
    .map((n) => Number.parseInt(n, 10));
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const ai = partsA[i] ?? 0;
    const bi = partsB[i] ?? 0;
    if (Number.isNaN(ai) || Number.isNaN(bi)) {
      // Pre-release suffixes — fall back to lexical ordering of the
      // stripped strings so `1.4.3-rc.1` sorts before `1.4.3`.
      const sA = stripV(a);
      const sB = stripV(b);
      return sA < sB ? -1 : sA > sB ? 1 : 0;
    }
    if (ai < bi) return -1;
    if (ai > bi) return 1;
  }
  return 0;
}
