/**
 * The mood scale's colour for a score on the 1 to 5 scale: below 2 low,
 * below 3 under the middle, below 3.5 middle, otherwise good.
 *
 * One function and one set of thresholds for every surface that paints a
 * mood score (the heatmap, the chart's value bands, the weekday and
 * time-of-day bars, the tag rows, the distribution), so the same score is
 * the same colour wherever it shows. The four steps are the `--scale-*`
 * tokens in `globals.css`.
 */
export const MOOD_SCALE_STEPS = [
  { min: 1, max: 2, color: "var(--scale-low)" },
  { min: 2, max: 3, color: "var(--scale-mid-low)" },
  { min: 3, max: 3.5, color: "var(--scale-mid)" },
  { min: 3.5, max: 5, color: "var(--scale-good)" },
] as const;

export function moodScaleColor(score: number): string {
  for (const step of MOOD_SCALE_STEPS) {
    if (score < step.max) return step.color;
  }
  return MOOD_SCALE_STEPS[MOOD_SCALE_STEPS.length - 1].color;
}
