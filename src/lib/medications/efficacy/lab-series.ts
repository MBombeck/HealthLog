import { comparableReadings } from "@/lib/labs/comparable";
import type { LabHistoryReading } from "@/lib/mcp/rich-reads";

/**
 * The numeric readings of one lab series, oldest first, on one scale. A reading
 * whose unit does not convert to its marker's unit keeps its own unit on the
 * read, so it is left out here: the series, its before/after and its unit label
 * all follow the unit of the newest reading that has one.
 */
export function labReadingsOnOneScale(
  readings: readonly LabHistoryReading[],
): LabHistoryReading[] {
  const numeric = comparableReadings(readings).sort(
    (a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt),
  );
  const newest = numeric.at(-1);
  return newest ? comparableReadings(numeric, newest.unit) : [];
}
