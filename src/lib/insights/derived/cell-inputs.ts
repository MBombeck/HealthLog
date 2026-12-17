/**
 * The measurement types a derived cell reads, when that is all it reads.
 *
 * A cached cell that names its inputs (`inputsKeyPart`) survives a
 * measurement write that touched none of them, so a phone syncing steps all
 * day no longer rebuilds the blood-pressure band or the VO2max age with every
 * batch. A metric is listed only when its compute reads exactly these types
 * from the measurement table, beside the profile and the context whose own
 * writers delete every derived cell. The composites (readiness, the sleep
 * score, the deviation flag, the trajectory, the health score) read across
 * types and name nothing: every measurement write rebuilds them.
 *
 * `derived-cell-inputs-guard.test.ts` holds each listed compute to the types
 * it names in its own source.
 */
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";

import type { DerivedMetricId } from "./registry";

const FIXED: Partial<Record<DerivedMetricId, readonly string[]>> = {
  FITNESS_AGE: ["VO2_MAX"],
  VASCULAR_AGE_DELTA: ["VASCULAR_AGE", "PULSE_WAVE_VELOCITY"],
  SIX_MINUTE_WALK_BAND: ["SIX_MINUTE_WALK_DISTANCE", "WEIGHT"],
  BMI: ["WEIGHT", "HEIGHT"],
  HRV_BALANCE: HRV_MEASURES,
  RECOVERY_SCORE: ["RECOVERY_SCORE"],
  STRESS_SCORE: ["STRESS_SCORE"],
  STRAIN_SCORE: ["STRAIN_SCORE", "DAY_STRAIN"],
  WRIST_TEMPERATURE_BASELINE: ["WRIST_TEMPERATURE"],
  STAIR_ASCENT_SPEED_BASELINE: ["STAIR_ASCENT_SPEED"],
  STAIR_DESCENT_SPEED_BASELINE: ["STAIR_DESCENT_SPEED"],
};

/** Metrics that read the one type they are asked about, and nothing else. */
const OF_ITS_TYPE: ReadonlySet<DerivedMetricId> = new Set([
  "VITALS_BASELINE",
  "SAME_TIME_BASELINE",
]);

export function derivedCellInputs(
  metric: DerivedMetricId,
  type: string | null,
): readonly string[] | null {
  if (OF_ITS_TYPE.has(metric)) return type ? [type] : null;
  return FIXED[metric] ?? null;
}

/** For the guard: every metric listed, with the file that computes it. */
export const DERIVED_CELL_INPUT_SOURCES: Partial<
  Record<DerivedMetricId, string>
> = {
  FITNESS_AGE: "fitness-age.ts",
  VASCULAR_AGE_DELTA: "vascular-age.ts",
  SIX_MINUTE_WALK_BAND: "six-minute-walk.ts",
  BMI: "bmi.ts",
  HRV_BALANCE: "hrv-balance.ts",
  RECOVERY_SCORE: "wellness-scores.ts",
  STRESS_SCORE: "wellness-scores.ts",
  STRAIN_SCORE: "wellness-scores.ts",
  WRIST_TEMPERATURE_BASELINE: "baseline.ts",
  STAIR_ASCENT_SPEED_BASELINE: "baseline.ts",
  STAIR_DESCENT_SPEED_BASELINE: "baseline.ts",
  VITALS_BASELINE: "baseline.ts",
  SAME_TIME_BASELINE: "same-time-baseline.ts",
};
