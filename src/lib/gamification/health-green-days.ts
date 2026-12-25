/**
 * The green days behind the BMI, blood-pressure and pulse badges.
 *
 * A green day is judged by the rule every other surface judges that metric
 * by, never by a rule of its own:
 *
 *   - blood pressure: the day's mean systolic and diastolic, in target by
 *     `isBpReadingInTarget` against the person's effective targets: the
 *     "in target" tile's rule, applied to the day's mean where the tile
 *     counts each pair. No targets (no date of birth and no own band), no
 *     green day, as the tile shows no share.
 *   - pulse: the day's resting heart rate (its resting row, else the
 *     low-percentile proxy, `mergeRestingWithProxy`), in the resting band by
 *     `isRestingPulseInTarget`. The day mean of every pulse reading counted a
 *     workout as a day out of range.
 *   - BMI: the day's mean weight over the profile height, on the
 *     days the adult cut-offs apply to.
 *
 * Until 1.51 the first two judged the raw pulse day mean and the systolic and
 * diastolic means against fixed bands. A badge earned under that rule stays
 * earned (`holdEarnedGreenBadges`).
 */
import { bmiOf, classifyBMI } from "@/lib/analytics/classifications";
import { isBpReadingInTarget } from "@/lib/analytics/bp-in-target";
import type { BpTargets } from "@/lib/analytics/bp-targets";
import {
  isRestingPulseInTarget,
  type RestingPulseTarget,
} from "@/lib/analytics/pulse-targets";
import {
  mergeRestingWithProxy,
  type PulseSample,
} from "@/lib/analytics/resting-pulse";

import { toDaySeries } from "./achievement-day-series";
import type { AchievementMetricKey, AchievementProgress } from "./achievements";

/**
 * One SQL-aggregated vitals bucket: every non-deleted, non-import
 * row of `type` inside the badge-owner's LOCAL hour `hour` of day `dayKey`,
 * folded to a row count + value sum by the database. Green days need the
 * per-day per-type MEAN (Σsum / Σcount across the day's hour buckets), the
 * count badges need row counts, the engagement / consistency series need day
 * presence, and the hidden night-owl / early-bird / leap-day tallies need
 * per-hour row counts.
 */
export type VitalsHourBucket = {
  type: "WEIGHT" | "BLOOD_PRESSURE_SYS" | "BLOOD_PRESSURE_DIA" | "PULSE";
  /** User-local YYYY-MM-DD. */
  dayKey: string;
  /** User-local hour 0–23. */
  hour: number;
  /** Number of raw rows folded into this bucket. */
  rowCount: number;
  /** Sum of the raw rows' values (feeds the per-day mean). */
  valueSum: number;
};

export interface HealthGreenDayInput {
  buckets: readonly VitalsHourBucket[];
  heightCm: number | null;
  /** The days the adult BMI cut-offs grade (`whoWeightBandsDayTest`). */
  bmiGraded: (dayKey: string) => boolean;
  /** The person's effective blood-pressure targets, or null without any. */
  bpTargets: BpTargets | null;
  /** Resting rows recorded by the person (no file import), one per day. */
  restingRows: readonly PulseSample[];
  /** The resting proxy per day, from every pulse reading of the day. */
  restingProxy: readonly PulseSample[];
  /** The resting band. */
  pulseTarget: Pick<
    RestingPulseTarget,
    "greenMin" | "greenMax" | "unremarkableMin"
  >;
  /** The badge owner's local day of an instant. */
  dayKeyOf: (d: Date) => string;
}

type Acc = { sum: number; count: number };

export function getHealthGreenDaySeries(input: HealthGreenDayInput) {
  const dayStats = new Map<
    string,
    { weight: Acc; bpSys: Acc; bpDia: Acc; pulse: Acc }
  >();
  for (const b of input.buckets) {
    const slot = dayStats.get(b.dayKey) ?? {
      weight: { sum: 0, count: 0 },
      bpSys: { sum: 0, count: 0 },
      bpDia: { sum: 0, count: 0 },
      pulse: { sum: 0, count: 0 },
    };
    const acc =
      b.type === "WEIGHT"
        ? slot.weight
        : b.type === "BLOOD_PRESSURE_SYS"
          ? slot.bpSys
          : b.type === "BLOOD_PRESSURE_DIA"
            ? slot.bpDia
            : slot.pulse;
    acc.sum += b.valueSum;
    acc.count += b.rowCount;
    dayStats.set(b.dayKey, slot);
  }

  const bmiGreenDays: string[] = [];
  const bpGreenDays: string[] = [];
  for (const [dayKey, slot] of dayStats.entries()) {
    if (input.heightCm && slot.weight.count > 0 && input.bmiGraded(dayKey)) {
      const bmi = bmiOf(slot.weight.sum / slot.weight.count, input.heightCm);
      if (classifyBMI(bmi).severity === "normal") bmiGreenDays.push(dayKey);
    }
    if (
      input.bpTargets &&
      slot.bpSys.count > 0 &&
      slot.bpDia.count > 0 &&
      isBpReadingInTarget(
        slot.bpSys.sum / slot.bpSys.count,
        slot.bpDia.sum / slot.bpDia.count,
        input.bpTargets,
      )
    ) {
      bpGreenDays.push(dayKey);
    }
  }

  // A proxy day counts only when the person recorded pulse that day: a day
  // holding nothing but a file import earns no badge, as the buckets exclude
  // imports.
  const recordedPulseDays = new Set(
    input.buckets.filter((b) => b.type === "PULSE").map((b) => b.dayKey),
  );
  const resting = mergeRestingWithProxy({
    restingSamples: input.restingRows,
    proxySamples: input.restingProxy.filter((p) =>
      recordedPulseDays.has(input.dayKeyOf(p.measuredAt)),
    ),
    dayKeyOf: input.dayKeyOf,
  });
  const pulseGreenDays = resting.series
    .filter((day) => isRestingPulseInTarget(day.value, input.pulseTarget))
    .map((day) => input.dayKeyOf(day.measuredAt));

  return {
    bmi: toDaySeries(bmiGreenDays),
    bp: toDaySeries(bpGreenDays),
    pulse: toDaySeries(pulseGreenDays),
  };
}

/** The streak metrics whose green day changed its rule in 1.51. */
const RULE_CHANGED_GREEN_METRICS: ReadonlySet<AchievementMetricKey> = new Set([
  "bpGreenStreak",
  "pulseGreenStreak",
]);

/**
 * Keep a stored blood-pressure or pulse badge earned. The streak is now
 * counted by the shared rules, which can find a shorter run than the old
 * rule did; a badge the person already holds is not taken away by that.
 */
export function holdEarnedGreenBadges(
  achievements: readonly AchievementProgress[],
  stored: ReadonlyArray<{ achievementId: string; unlockedAt: Date }>,
): AchievementProgress[] {
  return achievements.map((a) => {
    const unlockedAt = stored.find((s) => s.achievementId === a.id)?.unlockedAt;
    if (a.unlocked || !unlockedAt || !RULE_CHANGED_GREEN_METRICS.has(a.metric))
      return a;
    return {
      ...a,
      unlocked: true,
      progressPercent: 100,
      completedAt: unlockedAt.toISOString(),
    };
  });
}
