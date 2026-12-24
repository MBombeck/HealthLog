/**
 * The channels the mood page correlates mood against, and the day value each
 * one brings. The Coach's mood card pairs through this too, so the model and
 * the page score one pair on one series.
 */
import type { MeasurementType } from "@/generated/prisma/enums";
import type { DailyValue } from "@/lib/insights/comprehensive-overview/daily-series";
import type {
  CrossMetricMeasurement,
  DailyPoint,
} from "@/lib/insights/mood-aggregates";
import { metricDailyPoints } from "@/lib/insights/mood-crosstab";
import { daysBetweenDateKeys, userDayKey } from "@/lib/tz/format";

/**
 * The channels read from the cross-metric rows, by the key the UI reads. The
 * single source for the computed correlations and for the types the reads
 * fetch, so the two never drift.
 */
const ROW_CHANNELS = {
  sleep: "SLEEP_DURATION",
  steps: "ACTIVITY_STEPS",
  weight: "WEIGHT",
  bloodPressureSystolic: "BLOOD_PRESSURE_SYS",
} as const satisfies Record<string, MeasurementType>;

/** `pulse` is the resting pulse, a day series of its own (see below). */
export type CorrelationKey = keyof typeof ROW_CHANNELS | "pulse";

export const CORRELATION_KEYS: readonly CorrelationKey[] = [
  "sleep",
  "steps",
  "pulse",
  "weight",
  "bloodPressureSystolic",
];

/** The types the correlations need from the cross-metric rows. */
export const CORRELATION_FETCH_TYPES: MeasurementType[] =
  Object.values(ROW_CHANNELS);

/** What the channels are built from, read once for all of them. */
export interface CorrelationInput {
  measurements: CrossMetricMeasurement[];
  /**
   * The resting pulse by day (`readRestingPulseDaily`), as the pulse page's
   * "Mood × resting pulse" and the overview score the same pair. The mean of
   * a day's pulse readings folds in workouts, so two pages scoring one pair
   * on the two series could disagree in sign.
   */
  restingDaily: readonly DailyValue[];
  userPriorityJson: unknown;
  now: Date;
  tz: string;
}

/** One channel's day values as day points (0 = today). */
export function correlationDailySeries(
  key: CorrelationKey,
  input: CorrelationInput,
): DailyPoint[] {
  const { measurements, restingDaily, userPriorityJson, now, tz } = input;
  if (key !== "pulse") {
    return metricDailyPoints(
      measurements,
      ROW_CHANNELS[key],
      userPriorityJson,
      tz,
      now,
    );
  }
  const todayKey = userDayKey(now, tz);
  return restingDaily
    .map(({ day, value }) => ({
      dayOffset: daysBetweenDateKeys(day, todayKey),
      value,
    }))
    .filter((point) => point.dayOffset >= 0)
    .sort((a, b) => a.dayOffset - b.dayOffset);
}
