/**
 * The figures a score page shows beside each sleep part: what the part was
 * scored from on the night, and the window's usual in the same unit. Pure.
 */
import type { NightSummary, SleepSubScoreKey } from "./sleep-score";
import type { ScoreObserved, ScoreUsual } from "./types";

/**
 * 1.50 — on a sleep sub-score: what the part was scored from that night
 * (asleep minutes `min`, efficiency and REM plus deep share `%`, the asleep
 * midpoint `clock`, the spread of midpoints `sd-min`), and the window's usual
 * in the same unit (null for consistency, itself a window figure). Null when
 * the part has no value. Additive.
 */
export interface PartReading {
  observed?: ScoreObserved | null;
  usual?: ScoreUsual | null;
}

/**
 * Each sleep part's reading on `latest` and the window's usual for it, the
 * figures a score page shows beside the part. Pure; exported for tests.
 */
export function sleepPartReadings(
  latest: NightSummary,
  nights: readonly NightSummary[],
  habitualMidpoint: number | null,
  spread: number | null,
): Record<
  SleepSubScoreKey,
  { observed: ScoreObserved | null; usual: ScoreUsual | null }
> {
  const asOf = latest.night;
  const mean = (values: number[]): ScoreUsual | null =>
    values.length > 0
      ? { value: Math.round(values.reduce((a, b) => a + b, 0) / values.length) }
      : null;
  const efficiencyOf = (n: NightSummary): number | null =>
    n.inBedMinutes != null && n.inBedMinutes > 0
      ? Math.min(100, (n.asleepMinutes / n.inBedMinutes) * 100)
      : null;
  const compositionOf = (n: NightSummary): number | null =>
    n.hasStageBreakdown && n.asleepMinutes > 0
      ? ((n.remMinutes + n.deepMinutes) / n.asleepMinutes) * 100
      : null;
  const present = (v: number | null): v is number => v !== null;
  const efficiency = efficiencyOf(latest);
  const composition = compositionOf(latest);
  return {
    sufficiency: {
      observed: {
        value: Math.round(latest.asleepMinutes),
        unit: "min",
        asOf,
      },
      usual: mean(nights.map((n) => n.asleepMinutes)),
    },
    efficiency: {
      observed:
        efficiency === null
          ? null
          : { value: Math.round(efficiency), unit: "%", asOf },
      usual: mean(nights.map(efficiencyOf).filter(present)),
    },
    composition: {
      observed:
        composition === null
          ? null
          : { value: Math.round(composition), unit: "%", asOf },
      usual: mean(nights.map(compositionOf).filter(present)),
    },
    timing: {
      observed:
        latest.midpoint === null
          ? null
          : { value: Math.round(latest.midpoint), unit: "clock", asOf },
      usual:
        habitualMidpoint === null
          ? null
          : { value: Math.round(habitualMidpoint) % 1440 },
    },
    consistency: {
      observed:
        spread === null
          ? null
          : { value: Math.round(spread), unit: "sd-min", asOf },
      usual: null,
    },
  };
}

/** Each sub-score with its reading; a sub-score without a value gets none. */
export function withSleepReadings<
  T extends { key: SleepSubScoreKey; value: number | null },
>(
  subScores: T[],
  readings: ReturnType<typeof sleepPartReadings>,
): Array<T & { observed: ScoreObserved | null; usual: ScoreUsual | null }> {
  return subScores.map((s) => {
    const reading = s.value === null ? null : readings[s.key];
    return {
      ...s,
      observed: reading?.observed ?? null,
      usual: reading?.observed ? reading.usual : null,
    };
  });
}
