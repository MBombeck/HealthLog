import { sameLabUnit } from "@/lib/labs/unit-normalise";
import type { LabHistoryReading } from "@/lib/mcp/rich-reads";

/**
 * The numeric readings of one lab series, oldest first, on one scale. A reading
 * whose unit does not convert to its marker's unit keeps its own unit on the
 * read, so it is left out here: the series, its before/after and its unit label
 * all follow the newest reading's unit, the rule the Coach history uses.
 */
export function labReadingsOnOneScale(
  readings: readonly LabHistoryReading[],
): LabHistoryReading[] {
  const numeric = readings
    .filter((r) => r.value !== null)
    .sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt));
  const newest = numeric.at(-1);
  if (!newest) return [];
  return numeric.filter((r) => sameLabUnit(r.unit, newest.unit));
}
