/**
 * The normal resting pulse of an adult, the one copy of its numbers.
 *
 * Normal is 60 to 100 bpm. 40 to 59 is unremarkable: it is common in trained
 * hearts, in sleep and with rate-lowering medication, so no surface colours
 * it, warns about it or calls it low. Source for both: American Heart
 * Association, "All About Heart Rate", 2024 (`AHA_2024_RHR` in
 * `medical-citations.ts`): resting 60 to 100 for adults, as low as 40 in
 * athletes.
 *
 * Every reader gets it through here: the reference backbone, the metric and
 * signal registries, the age table (`norms.ts`, which adds the rows of
 * children and is what `restingPulseRange` reads), the goal card and the
 * dashboard bands (`pulse-targets.ts`), the prompts and MCP. A person's own
 * target goes before it. `src/__tests__/resting-pulse-range-guard.test.ts`
 * fails on a second copy.
 */
export const ADULT_RESTING_PULSE = {
  low: 60,
  high: 100,
  /** From here up to `low` a resting pulse is unremarkable. */
  unremarkableLow: 40,
} as const;
