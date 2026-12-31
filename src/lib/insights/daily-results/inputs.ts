/**
 * The three stored daily results and the measurement types each one rests on.
 * Light on purpose: the cache invalidation reads it on every write.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";

export type DailyResult = "strain" | "stress" | "readiness";

/** In the order they are worked out: readiness reads the training load. */
export const DAILY_RESULTS: readonly DailyResult[] = [
  "strain",
  "stress",
  "readiness",
];

/**
 * Besides these, strain and the training load rest on the workouts, and
 * readiness on the mood entries and on the strain of the days before.
 */
export const DAILY_RESULT_INPUTS: Record<
  DailyResult,
  readonly MeasurementType[]
> = {
  strain: [
    "ACTIVE_ENERGY_BURNED",
    "WORKOUT_EFFORT_SCORE",
    "ESTIMATED_WORKOUT_EFFORT_SCORE",
    "RESTING_HEART_RATE",
  ],
  stress: ["HEART_RATE_VARIABILITY"],
  readiness: [
    "SLEEP_DURATION",
    "RESTING_HEART_RATE",
    "PULSE",
    ...HRV_MEASURES,
    "RESPIRATORY_RATE",
    "WRIST_TEMPERATURE",
    "SKIN_TEMPERATURE",
    "BODY_TEMPERATURE_DEVIATION",
    "OXYGEN_SATURATION",
    "SLEEP_DEBT",
  ],
};

const INPUT_TYPES: ReadonlySet<string> = new Set(
  Object.values(DAILY_RESULT_INPUTS).flat(),
);

/** Every measurement type a stored daily result rests on. */
export const ALL_DAILY_RESULT_INPUTS = [...INPUT_TYPES] as MeasurementType[];

/** Whether a write to these types can change a stored daily result. */
export function touchesDailyResults(types: Iterable<string>): boolean {
  for (const type of types) if (INPUT_TYPES.has(type)) return true;
  return false;
}
