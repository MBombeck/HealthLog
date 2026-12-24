import { apiError } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";

import { seedValueRange } from "./analyte-match";

/**
 * The 422 for a hand-entered reading outside the range its marker's template
 * allows (an eye test's axis, ADD or PD, `BiomarkerSeed.valueRange`), or null
 * when the value fits or the marker has no such range. Values are compared
 * in the marker's unit, after any conversion. An edit that keeps the stored
 * value (`previous`) is never refused: only a changed number is checked.
 */
export function valueRangeRefusal(
  markerName: string,
  value: number,
  previous?: { value: number | null },
) {
  if (previous && previous.value === value) return null;
  const range = seedValueRange(markerName);
  if (!range || (value >= range.min && value <= range.max)) return null;
  annotate({
    action: { name: "labs.value.out-of-range" },
    meta: { min: range.min, max: range.max },
  });
  return apiError(
    `${markerName} takes values from ${range.min} to ${range.max}`,
    422,
    { errorCode: "labs.value.outOfRange", min: range.min, max: range.max },
  );
}
