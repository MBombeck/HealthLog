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

/**
 * Whether a score still stands for now: the one rule for every score,
 * HealthLog's own and a device's. The value says so itself (`fresh`, with
 * the day it describes in `asOfDay`); one without the field makes no
 * statement about its day and stands. A score that does not stand has no
 * ring, no band and no sentence anywhere, at most "last {score} on {day}".
 */
export function standsForNow(value: { fresh?: unknown }): boolean {
  return value.fresh !== false;
}

/** The scores that have a value, in their order. */
export function scoresWithValue<T extends { score: number | null }>(
  scores: readonly T[],
): T[] {
  return scores.filter((s) => hasScoreValue(s.score));
}
