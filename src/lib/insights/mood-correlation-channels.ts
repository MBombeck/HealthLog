/**
 * The channels the mood page correlates mood against, and the rows each one
 * reads from the mood page's cross-metric read.
 */
import type { MeasurementType } from "@/generated/prisma/enums";
import { restingPulseSeriesOf } from "@/lib/analytics/resting-pulse";
import { applyPayloadBudget } from "@/lib/insights/bucket-series";
import type { CrossMetricMeasurement } from "@/lib/insights/mood-aggregates";
import { userDayKey } from "@/lib/tz/format";

/**
 * The cross-metric channels the mood page correlates against,
 * mapping the correlation key the UI reads to its measurement type. This
 * is the single source for both the `correlations` object below and the
 * `fetchMoodAggregates` measurement `in:[...]` filter, so the two can
 * never drift out of sync.
 *
 * `pulse` is scored against the RESTING pulse built from these PULSE rows and
 * the RESTING_HEART_RATE rows ({@link correlationRows}).
 */
export const CORRELATION_METRICS = {
  sleep: "SLEEP_DURATION",
  steps: "ACTIVITY_STEPS",
  pulse: "PULSE",
  weight: "WEIGHT",
  bloodPressureSystolic: "BLOOD_PRESSURE_SYS",
} as const;

export type CorrelationKey = keyof typeof CORRELATION_METRICS;

/** Every type the correlations read: the channels plus the resting rows. */
export const CORRELATION_FETCH_TYPES: MeasurementType[] = [
  ...Object.values(CORRELATION_METRICS),
  "RESTING_HEART_RATE",
];

/**
 * One channel's rows. `pulse` reads the resting pulse, as the pulse page's
 * "Mood × resting pulse" and the overview score the same pair
 * (`restingPulseSeriesOf`): a raw PULSE day-mean folds in workout heart
 * rate, so the two pages scored one pair on two series and could disagree
 * in sign.
 */
export function correlationRows(
  measurements: CrossMetricMeasurement[],
  key: CorrelationKey,
  tz: string,
): Array<{ measuredAt: Date; value: number }> {
  const rowsOf = (type: string) =>
    measurements
      .filter((m) => m.type === type)
      .map((m) => ({ measuredAt: m.measuredAt, value: m.value }));
  if (key !== "pulse") return rowsOf(CORRELATION_METRICS[key]);
  return restingPulseSeriesOf({
    restingSamples: rowsOf("RESTING_HEART_RATE"),
    pulseSamples: rowsOf(CORRELATION_METRICS.pulse),
    dayKeyOf: (d) => userDayKey(d, tz),
  });
}

/**
 * One channel's daily series, as the mood page pairs it with mood. The Coach
 * mood card pairs through this too, so the model and the page score one
 * pair on one series.
 */
export function correlationDailySeries(
  measurements: CrossMetricMeasurement[],
  key: CorrelationKey,
  now: Date,
  tz: string,
) {
  return applyPayloadBudget(correlationRows(measurements, key, tz), {
    now,
    tz,
  });
}
