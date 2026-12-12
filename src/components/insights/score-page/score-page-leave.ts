/**
 * Whether a score page sends the reader back to Insights.
 *
 * A score with no value anywhere has no page: no ring leads there, so a
 * bookmark or a typed address goes back (`src/lib/data/shown.ts`). The
 * served `days` cover only the 30 days around the shown day, though, so an
 * empty window is not "no value": the reader may have picked a day before
 * the first value or inside a gap, or the last value may lie further back.
 * Only the opening view (no day picked) leaves, and only when the presence
 * answer (`scores` on `/api/insights/presence`) says the score never had a
 * value. While that answer is pending or failed, the page stays: an error
 * hides nothing.
 */
export function leavesScorePage({
  day,
  detail,
  known,
}: {
  /** The day the reader picked; null on the opening view. */
  day: string | null;
  detail: { days: readonly unknown[]; score: number | null } | null;
  /** Presence's answer for this score; undefined while pending or failed. */
  known: boolean | undefined;
}): boolean {
  if (day !== null) return false;
  if (!detail) return true;
  return detail.days.length === 0 && detail.score === null && known === false;
}
