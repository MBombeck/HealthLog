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
 * types and name nothing: every measurement write rebuilds them, and so do
 * the wellness scores, whose recovery cell lays the readiness blend under
 * the ring.
 *
 * `derived-cell-inputs-guard.test.ts` does not trust this list: it follows
 * each listed metric from its arm in `dispatch.ts` through every module of
 * the computation layer it imports, and every module on that path that
 * reads the database may name only the types listed here.
 */
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";

import type { DerivedMetricId } from "./registry";

const FIXED: Partial<Record<DerivedMetricId, readonly string[]>> = {
  FITNESS_AGE: ["VO2_MAX"],
  VASCULAR_AGE_DELTA: ["VASCULAR_AGE", "PULSE_WAVE_VELOCITY"],
  SIX_MINUTE_WALK_BAND: ["SIX_MINUTE_WALK_DISTANCE", "WEIGHT"],
  BMI: ["WEIGHT", "HEIGHT"],
  HRV_BALANCE: HRV_MEASURES,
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
