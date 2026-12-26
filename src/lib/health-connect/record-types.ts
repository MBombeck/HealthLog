import type { MeasurementType } from "@/generated/prisma/client";
import type {
  HC_CYCLE_RECORD_TYPES,
  HcSyncRecordType,
} from "@/lib/validations/health-connect-sync";

/**
 * The measurement types a record type becomes, the leading one first: its
 * newest reading is the record type's. Workouts, meals, heights and cycle
 * days are no measurements.
 */
export const RECORD_MEASUREMENT_TYPES: Record<
  Exclude<
    HcSyncRecordType,
    | "ExerciseSessionRecord"
    | "NutritionRecord"
    | "HeightRecord"
    | (typeof HC_CYCLE_RECORD_TYPES)[number]
  >,
  readonly [MeasurementType, ...MeasurementType[]]
> = {
  WeightRecord: ["WEIGHT"],
  BodyFatRecord: ["BODY_FAT"],
  LeanBodyMassRecord: ["LEAN_BODY_MASS"],
  BloodPressureRecord: ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"],
  RestingHeartRateRecord: ["RESTING_HEART_RATE"],
  HeartRateVariabilityRmssdRecord: ["HRV_RMSSD"],
  OxygenSaturationRecord: ["OXYGEN_SATURATION"],
  RespiratoryRateRecord: ["RESPIRATORY_RATE"],
  BloodGlucoseRecord: ["BLOOD_GLUCOSE"],
  BodyTemperatureRecord: ["BODY_TEMPERATURE"],
  Vo2MaxRecord: ["VO2_MAX"],
  HeartRateRecord: ["PULSE"],
  SleepSessionRecord: ["SLEEP_DURATION"],
  BodyWaterMassRecord: ["TOTAL_BODY_WATER"],
  BoneMassRecord: ["BONE_MASS"],
  MindfulnessSessionRecord: ["MINDFUL_MINUTES"],
  SkinTemperatureRecord: ["BODY_TEMPERATURE_DEVIATION"],
};
