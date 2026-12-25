/**
 * Which case of `phone-batch-cases.ts` stands for each kind of item a Health
 * Connect batch carries: `health-connect/batch, <name>`. Items named alike go
 * through the same write.
 *
 * A record type or metric without an entry does not compile, and
 * `src/__tests__/phone-batch-rule-guard.test.ts` fails when the case is
 * missing. A new write path gets a case of its own: one route can say "send
 * this again" for its day totals and lose a meal.
 */
import type {
  HcAggregate,
  HcSyncRecordType,
} from "@/lib/validations/health-connect-sync";

export const HEALTH_CONNECT_CASE_OF = {
  WeightRecord: "readings",
  BodyFatRecord: "readings",
  LeanBodyMassRecord: "readings",
  BloodPressureRecord: "readings",
  RestingHeartRateRecord: "readings",
  HeartRateVariabilityRmssdRecord: "readings",
  OxygenSaturationRecord: "readings",
  RespiratoryRateRecord: "readings",
  BloodGlucoseRecord: "readings",
  BodyTemperatureRecord: "readings",
  Vo2MaxRecord: "readings",
  BodyWaterMassRecord: "readings",
  BoneMassRecord: "readings",
  HeartRateRecord: "readings",
  SleepSessionRecord: "readings",
  MindfulnessSessionRecord: "readings",
  SkinTemperatureRecord: "readings",
  ExerciseSessionRecord: "workouts",
  NutritionRecord: "meals",
  MenstruationFlowRecord: "period days",
  MenstruationPeriodRecord: "period days",
  IntermenstrualBleedingRecord: "cycle details",
  BasalBodyTemperatureRecord: "cycle details",
  OvulationTestRecord: "cycle details",
  CervicalMucusRecord: "cycle details",
  SexualActivityRecord: "cycle details",
  HeightRecord: "heights",
  STEPS_COUNT_TOTAL: "day totals",
  ACTIVE_CALORIES_TOTAL: "day totals",
  DISTANCE_TOTAL: "day totals",
  FLOORS_CLIMBED_TOTAL: "day totals",
  BASAL_CALORIES_TOTAL: "day totals",
  WHEELCHAIR_PUSHES_COUNT_TOTAL: "day totals",
  HYDRATION_VOLUME_TOTAL: "water",
  HEART_RATE_BPM: "hourly means",
  OXYGEN_SATURATION_PCT: "hourly means",
  RESPIRATORY_RATE_PER_MIN: "hourly means",
  SCREEN_TIME_DAY: "screen time",
} as const satisfies Record<HcSyncRecordType | HcAggregate["metric"], string>;

/**
 * Kinds whose case is still to come, with the reason. The guard fails once
 * the case exists and the entry is still here.
 */
export const WITHOUT_A_CASE: Readonly<Record<string, string>> = {
  meals: "the meal write gets the rule, and its case, in a change of its own",
};
