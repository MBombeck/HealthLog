/**
 * The one scale an adherence rate is judged on: the target page, the health
 * alerts, the achievement and the chart's goal line. 75 % used to read "Good"
 * on the target page and "Low compliance" in the insights. Client-safe.
 */

/** From here a rate is good; below it is low. The usual clinical cut-off. */
export const GOOD_ADHERENCE = 80;
export const VERY_GOOD_ADHERENCE = 90;

export type AdherenceGrade = "very-good" | "good" | "low";

export function adherenceGrade(rate: number): AdherenceGrade {
  if (rate >= VERY_GOOD_ADHERENCE) return "very-good";
  return rate >= GOOD_ADHERENCE ? "good" : "low";
}
