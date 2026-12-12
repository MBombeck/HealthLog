import type { ChartRangePoints } from "@/lib/dashboard/chart-overlay-prefs";

/**
 * The range a nutrients page opens on, from its `?range=` parameter: the
 * overview hands its range to a nutrient's page and back, so both show the
 * same days. Anything else opens on 30 days.
 */
export function rangeFromParam(value: string | null): ChartRangePoints {
  if (value === "7") return 7;
  if (value === "90") return 90;
  if (value === "0") return 0;
  return 30;
}
