/**
 * Of sessions that overlap in time, keep the one from the better-ranked app
 * (ties: the earlier start). Sessions that overlap nothing are all kept.
 */
export function keepNonOverlapping<T extends { start: number; end: number }>(
  sessions: readonly T[],
  rank: (s: T) => number,
): T[] {
  const ordered = [...sessions].sort(
    (a, b) => rank(a) - rank(b) || a.start - b.start,
  );
  const kept: T[] = [];
  for (const s of ordered) {
    if (kept.some((k) => s.start < k.end && k.start < s.end)) continue;
    kept.push(s);
  }
  return kept.sort((a, b) => a.start - b.start);
}
