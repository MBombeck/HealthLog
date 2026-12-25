/**
 * One answer to "which module owns this measurement type".
 *
 * `moduleForMeasurementType` (`measurement-scope.ts`) is that answer, and the
 * day view, the digest, the search, the setup derivation and MCP read it. Two
 * other maps answer the same question for their own surface and cannot import
 * it, because its signal registry must not ride into the browser bundle: the
 * report leaf map (`LEAF_MODULE`, read by the doctor report and the clinician
 * link) and the dashboard summary keys (`summary:<TYPE>` in `surface.ts`).
 * Where they disagree, a switched-off module hides a value on one surface and
 * keeps it on the next.
 *
 * This test walks every `MeasurementType` in `prisma/schema.prisma`, not only
 * the ones a surface happens to list:
 *
 *   1. Every type has an owner or a written decision that it has none
 *      (`UNSCOPED_REVIEWED_TYPES`). The two still waiting for one are named.
 *   2. The report and the dashboard agree with the owner, except for the
 *      disagreements recorded below. Those lists are a ratchet: a type that
 *      comes into agreement must leave them, and a new disagreement fails.
 *
 * The recorded disagreements are open product questions, not settled design,
 * with one exception: heart-rate variability (SDNN and RMSSD) stays ungated in
 * the report on purpose (`catalogue-guard.test.ts`), so a report with Recovery
 * off keeps an account's only HRV series.
 */
import { describe, expect, it } from "vitest";

import { readSource } from "@/__tests__/helpers/source-files";
import type { MeasurementType } from "@/generated/prisma/client";
import {
  UNSCOPED_REVIEWED_TYPES,
  moduleForMeasurementType,
} from "@/lib/modules/measurement-scope";
import type { ModuleKey } from "@/lib/modules/registry";
import { surfaceModule } from "@/lib/modules/surface";
import {
  LEAF_MODULE,
  MEASUREMENT_LEAF_IDS,
} from "@/lib/report-selection/catalogue";

type Owner = ModuleKey | null;

/** Types nobody has decided an owner for yet. */
const AWAITING_OWNER: readonly MeasurementType[] = [
  // The report gives it to workouts, the derived score to recovery.
  "STRAIN_SCORE",
  // The report gives it to workouts; walking steadiness itself is unowned.
  "WALKING_STEADINESS_EVENT",
];

/** The report's owner where it differs from `moduleForMeasurementType`. */
const REPORT_DIVERGES: Partial<Record<MeasurementType, Owner>> = {
  // Ambient movement and gait: the report gates them on workouts, every
  // other surface leaves them unowned.
  ACTIVITY_STEPS: "workouts",
  ACTIVE_ENERGY_BURNED: "workouts",
  BASAL_ENERGY_BURNED: "workouts",
  ENERGY_EXPENDITURE_KJ: "workouts",
  EXERCISE_MINUTES: "workouts",
  MODERATE_ACTIVITY_MINUTES: "workouts",
  VIGOROUS_ACTIVITY_MINUTES: "workouts",
  STAND_MINUTES: "workouts",
  STAND_HOURS: "workouts",
  FLIGHTS_CLIMBED: "workouts",
  WHEELCHAIR_PUSHES: "workouts",
  WHEELCHAIR_DISTANCE: "workouts",
  WALKING_RUNNING_DISTANCE: "workouts",
  PHYSICAL_EFFORT: "workouts",
  WALKING_SPEED: "workouts",
  WALKING_STEADINESS: "workouts",
  WALKING_ASYMMETRY: "workouts",
  WALKING_DOUBLE_SUPPORT: "workouts",
  WALKING_STEP_LENGTH: "workouts",
  SIX_MINUTE_WALK_DISTANCE: "workouts",
  STAIR_ASCENT_SPEED: "workouts",
  STAIR_DESCENT_SPEED: "workouts",
  WALKING_STEADINESS_EVENT: "workouts",
  STRAIN_SCORE: "workouts",
  // Recovery-owned readings the report shows with Recovery off. HRV on
  // purpose (see the header); the others undecided.
  HEART_RATE_VARIABILITY: null,
  HRV_RMSSD: null,
  RESTING_HEART_RATE: null,
  VO2_MAX: null,
  CARDIO_RECOVERY: null,
  CARDIO_LOAD: null,
  SKIN_TEMPERATURE: null,
};

/** The dashboard summary key's owner where it differs. */
const SUMMARY_DIVERGES: Partial<Record<MeasurementType, Owner>> = {
  // Owned on the dashboard by recovery, unowned everywhere else.
  SIX_MINUTE_WALK_DISTANCE: "recovery",
  STAIR_ASCENT_SPEED: "recovery",
  STAIR_DESCENT_SPEED: "recovery",
  // Owned everywhere else, never stripped from the dashboard summaries.
  HEART_RATE_VARIABILITY: null,
  VO2_MAX: null,
  SKIN_TEMPERATURE: null,
  AUDIO_EXPOSURE_ENV: null,
  AUDIO_EXPOSURE_HEADPHONE: null,
  AUDIO_EXPOSURE_EVENT: null,
  TIME_IN_DAYLIGHT: null,
  INDOOR_CO2: null,
  INDOOR_TEMPERATURE: null,
  INDOOR_HUMIDITY: null,
  SLEEP_SCORE: null,
  SLEEP_PERFORMANCE: null,
  SLEEP_EFFICIENCY: null,
  SLEEP_CONSISTENCY: null,
  SLEEP_NEED: null,
  SLEEP_DEBT: null,
  SLEEP_DISTURBANCE_COUNT: null,
  SLEEP_QUALITY_SELF: null,
  BREATHING_DISTURBANCE_EVENT: null,
  RECOVERY_SCORE: null,
  STRESS_SCORE: null,
  RESILIENCE: null,
  ANS_CHARGE: null,
  BODY_BATTERY: null,
  STRESS_LEVEL: null,
  TRAINING_READINESS: null,
  DAY_STRAIN: null,
  WORKOUT_STRAIN: null,
  CARDIO_LOAD: null,
  ACUTE_TRAINING_LOAD: null,
  WORKOUT_EFFORT_SCORE: null,
  ESTIMATED_WORKOUT_EFFORT_SCORE: null,
  CYCLING_DISTANCE: null,
  ROWING_DISTANCE: null,
  ROWING_SPEED: null,
  RUNNING_SPEED: null,
  RUNNING_POWER: null,
  RUNNING_GROUND_CONTACT_TIME: null,
  RUNNING_VERTICAL_OSCILLATION: null,
  RUNNING_STRIDE_LENGTH: null,
  PHQ9_SCORE: null,
  GAD7_SCORE: null,
  WHO5_SCORE: null,
  SCI_SCORE: null,
  MINDFUL_MINUTES: null,
  STATE_OF_MIND_VALENCE: null,
};

function schemaMeasurementTypes(): MeasurementType[] {
  const schema = readSource("prisma/schema.prisma", "enum MeasurementType {");
  const body = /enum MeasurementType \{([\s\S]*?)\}/.exec(schema)?.[1] ?? "";
  return body
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line)) as MeasurementType[];
}

const TYPES = schemaMeasurementTypes();

function divergences(
  ownerOn: (type: MeasurementType) => Owner,
  types: readonly MeasurementType[],
): Partial<Record<MeasurementType, Owner>> {
  const out: Partial<Record<MeasurementType, Owner>> = {};
  for (const type of types) {
    const there = ownerOn(type);
    if (there !== moduleForMeasurementType(type)) out[type] = there;
  }
  return out;
}

describe("measurement type ownership", () => {
  it("reads every type the schema declares", () => {
    expect(TYPES.length).toBeGreaterThan(100);
    expect(TYPES).toContain("WEIGHT");
    expect(TYPES).toContain("HEART_RATE_VARIABILITY");
  });

  it("has an owner or a written decision for every type", () => {
    const undecided = TYPES.filter(
      (type) =>
        moduleForMeasurementType(type) === null &&
        !UNSCOPED_REVIEWED_TYPES.has(type),
    ).sort();
    expect(
      undecided,
      "Give the type an owner in measurement-scope.ts or record it in UNSCOPED_REVIEWED_TYPES.",
    ).toEqual([...AWAITING_OWNER].sort());
  });

  it("agrees with the report leaf map, apart from the recorded differences", () => {
    expect(
      divergences(
        (type) => LEAF_MODULE[type] ?? null,
        TYPES.filter((type) => MEASUREMENT_LEAF_IDS.includes(type)),
      ),
      "LEAF_MODULE and moduleForMeasurementType disagree; align them, or leave REPORT_DIVERGES once they agree.",
    ).toEqual(REPORT_DIVERGES);
  });

  it("agrees with the dashboard summary keys, apart from the recorded differences", () => {
    expect(
      divergences((type) => surfaceModule(`summary:${type}`) ?? null, TYPES),
      "summary:<TYPE> in surface.ts and moduleForMeasurementType disagree; align them, or leave SUMMARY_DIVERGES once they agree.",
    ).toEqual(SUMMARY_DIVERGES);
  });
});
