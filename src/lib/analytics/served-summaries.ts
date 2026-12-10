/**
 * The per-type summaries a response carries: only the types with a reading.
 *
 * The builders seed every `MeasurementType` with an empty summary, so server
 * code can read `summaries.PULSE` without a guard. On the wire that seeding
 * is several hundred empty objects per read, for an account that logs a
 * dozen types. A type that is missing reads as `count` 0 for every client,
 * which is what the empty summary said, so the responses drop them.
 */
export function withReadingsOnly<S extends { count: number }>(
  summaries: Record<string, S>,
): Record<string, S> {
  const out: Record<string, S> = {};
  for (const [type, summary] of Object.entries(summaries)) {
    if (summary.count > 0) out[type] = summary;
  }
  return out;
}
