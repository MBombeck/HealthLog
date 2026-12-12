/**
 * The one rule for where a score appears: only with a value. A score that
 * cannot be computed (no sleep data for the sleep score, no HRV or resting
 * pulse for readiness), or whose last value is not today's, has no ring and
 * no entry: never an empty, stale or provisional face. The dashboard's score
 * row, the Insights score row and the morning's score tiles (the entry
 * points to the score pages) all filter through here. Client-safe.
 */

/** Whether a score has a value to show. */
export function hasScoreValue(score: number | null | undefined): boolean {
  return typeof score === "number" && Number.isFinite(score);
}

/** The scores that have a value, in their order. */
export function scoresWithValue<T extends { score: number | null }>(
  scores: readonly T[],
): T[] {
  return scores.filter((s) => hasScoreValue(s.score));
}
