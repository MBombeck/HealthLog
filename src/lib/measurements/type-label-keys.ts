/**
 * Per-measurement-type i18n label keys.
 *
 * Extracted from `measurement-list-meta.ts` so consumers that only need the
 * label map — the report selection catalogue, the jsPDF renderer, the public
 * clinician share view, any server component — do not pull the lucide icon
 * components into their module graph. The original module re-exports this map,
 * so there is one source of truth and no import site had to change.
 *
 * The `Record<MeasurementType, string>` annotation is the guarantee: a new
 * enum member without a label fails `pnpm typecheck` rather than reaching a
 * surface as a raw enum string.
 */
import type { MeasurementType } from "@/generated/prisma/client";

import { MEASUREMENT_TYPE_LABEL_KEYS } from "./type-label-key-table";
import { typeWords } from "./type-words";

export { MEASUREMENT_TYPE_LABEL_KEYS };

/**
 * Short forms for the places a metric name has one line: a tile header, a
 * trend-strip label, a list row's type line. Each value is the glossary's
 * `short` for the metric (`src/lib/i18n/glossary.json`, the concept whose
 * `shortKey` names it), agreed with the iOS client so both shorten alike; a
 * locale without a short carries the full name under the key. Running text,
 * tooltips, accessible names and the doctor report keep the full name.
 * Read it through `metricName`, never directly: the glossary guard holds
 * this map, the bundle and the glossary to one another.
 */
export const MEASUREMENT_TYPE_SHORT_LABEL_KEYS: Partial<
  Record<MeasurementType, string>
> = {
  TOTAL_BODY_WATER: "measurements.shortTypeTotalBodyWater",
  RESTING_HEART_RATE: "measurements.shortTypeRestingHeartRate",
  BLOOD_GLUCOSE: "measurements.shortTypeBloodGlucose",
  WALKING_RUNNING_DISTANCE: "measurements.shortTypeWalkingRunningDistance",
  SKIN_TEMPERATURE: "measurements.shortTypeSkinTemperature",
  AUDIO_EXPOSURE_ENV: "measurements.shortTypeAudioExposureEnv",
  AUDIO_EXPOSURE_HEADPHONE: "measurements.shortTypeAudioExposureHeadphone",
  TIME_IN_DAYLIGHT: "measurements.shortTypeTimeInDaylight",
  AUDIO_EXPOSURE_EVENT: "measurements.shortTypeAudioExposureEvent",
  RESPIRATORY_RATE: "measurements.shortTypeRespiratoryRate",
  LEAN_BODY_MASS: "measurements.shortTypeLeanBodyMass",
  WALKING_HEART_RATE_AVERAGE: "measurements.shortTypeWalkingHeartRateAverage",
  WALKING_DOUBLE_SUPPORT: "measurements.shortTypeWalkingDoubleSupport",
  WALKING_SPEED: "measurements.shortTypeWalkingSpeed",
  CARDIO_RECOVERY: "measurements.shortTypeCardioRecovery",
  WRIST_TEMPERATURE: "measurements.shortTypeWristTemperature",
  SIX_MINUTE_WALK_DISTANCE: "measurements.shortTypeSixMinuteWalkDistance",
  STAIR_ASCENT_SPEED: "measurements.shortTypeStairAscentSpeed",
  IRREGULAR_RHYTHM_NOTIFICATION:
    "measurements.shortTypeIrregularRhythmNotification",
  HIGH_HEART_RATE_EVENT: "measurements.shortTypeHighHeartRateEvent",
  LOW_HEART_RATE_EVENT: "measurements.shortTypeLowHeartRateEvent",
  HYPERTENSION_EVENT: "measurements.shortTypeHypertensionEvent",
  LOW_CARDIO_FITNESS_EVENT: "measurements.shortTypeLowCardioFitnessEvent",
  INSULIN_DELIVERY: "measurements.shortTypeInsulinDelivery",
  PEAK_EXPIRATORY_FLOW: "measurements.shortTypePeakExpiratoryFlow",
  WALKING_STEADINESS_EVENT: "measurements.shortTypeWalkingSteadinessEvent",
  BREATHING_DISTURBANCE_EVENT:
    "measurements.shortTypeBreathingDisturbanceEvent",
  SLEEP_NEED: "measurements.shortTypeSleepNeed",
  SLEEP_QUALITY_SELF: "measurements.shortTypeSleepQualitySelf",
  AVERAGE_HEART_RATE: "measurements.shortTypeAverageHeartRate",
  MAX_HEART_RATE: "measurements.shortTypeMaxHeartRate",
  BODY_TEMPERATURE_DEVIATION: "measurements.shortTypeBodyTemperatureDeviation",
  WHO5_SCORE: "measurements.shortTypeWho5Score",
  MINDFUL_MINUTES: "measurements.shortTypeMindfulMinutes",
  WORKOUT_EFFORT_SCORE: "measurements.shortTypeWorkoutEffortScore",
  ESTIMATED_WORKOUT_EFFORT_SCORE:
    "measurements.shortTypeEstimatedWorkoutEffortScore",
  PHYSICAL_EFFORT: "measurements.shortTypePhysicalEffort",
  CYCLING_DISTANCE: "measurements.shortTypeCyclingDistance",
  RUNNING_GROUND_CONTACT_TIME: "measurements.shortTypeRunningGroundContactTime",
  RUNNING_VERTICAL_OSCILLATION:
    "measurements.shortTypeRunningVerticalOscillation",
  RUNNING_STRIDE_LENGTH: "measurements.shortTypeRunningStrideLength",
  INDOOR_HUMIDITY: "measurements.shortTypeIndoorHumidity",
  ACUTE_TRAINING_LOAD: "measurements.shortTypeAcuteTrainingLoad",
  WAIST_CIRCUMFERENCE: "measurements.shortTypeWaistCircumference",
  WAIST_TO_HEIGHT: "measurements.shortTypeWaistToHeight",
  BODY_MASS_INDEX: "measurements.shortTypeBodyMassIndex",
  HEART_RATE_VARIABILITY: "measurements.shortTypeHeartRateVariability",
  HRV_RMSSD: "measurements.shortTypeHrvRmssd",
  SCI_SCORE: "measurements.shortTypeSciScore",
  AFIB_BURDEN: "measurements.shortTypeAfibBurden",
  SLEEP_SCORE: "measurements.shortTypeSleepScore",
  RECOVERY_SCORE: "measurements.shortTypeRecoveryScore",
  STRESS_SCORE: "measurements.shortTypeStressScore",
  STRAIN_SCORE: "measurements.shortTypeStrainScore",
};

/** A metric's full name and the form for a one-line slot. */
export interface MetricName {
  /** The name for running text, tooltips, accessible names and reports. */
  full: string;
  /** The name for a one-line slot; the full name when there is no short. */
  short: string;
}

/**
 * The one way a surface names a measurement type. A type without a label
 * reads as its words in both forms (`typeWords`), never as the identifier.
 */
/**
 * Metrics read as one value that are no single `MeasurementType`: blood
 * pressure is systolic over diastolic, the Health score and readiness are
 * composed. Same contract as the maps above, the
 * full name and the glossary's short form, reached through `metricName`.
 */
export const COMPOSITE_METRIC_LABEL_KEYS = {
  BLOOD_PRESSURE: {
    full: "measurements.typeBloodPressure",
    short: "measurements.shortTypeBloodPressure",
  },
  HEALTH_SCORE: {
    full: "insights.healthScore.label",
    short: "measurements.shortTypeHealthScore",
  },
  READINESS: {
    full: "insights.derived.composite.READINESS.title",
    short: "measurements.shortTypeReadiness",
  },
} as const;

export function metricName(
  type: string,
  t: (key: string) => string,
): MetricName {
  if (Object.hasOwn(COMPOSITE_METRIC_LABEL_KEYS, type)) {
    const keys =
      COMPOSITE_METRIC_LABEL_KEYS[
        type as keyof typeof COMPOSITE_METRIC_LABEL_KEYS
      ];
    return { full: t(keys.full), short: t(keys.short) };
  }
  const fullKey = MEASUREMENT_TYPE_LABEL_KEYS[type as MeasurementType];
  const full = fullKey ? t(fullKey) : typeWords(type);
  const shortKey = MEASUREMENT_TYPE_SHORT_LABEL_KEYS[type as MeasurementType];
  return { full, short: shortKey ? t(shortKey) : full };
}
