/**
 * Metrics whose stored values are whole numbers by construction. Keys are
 * `MeasurementType` values; typed as strings so client components can ask
 * without importing the Prisma client into the browser bundle.
 */
export const INTEGER_VALUED_MEASUREMENT_TYPES: ReadonlySet<string> = new Set([
  // Tallies — a fraction of one of these does not exist.
  "ACTIVITY_STEPS",
  "FLIGHTS_CLIMBED",
  "FALL_COUNT",
  "WHEELCHAIR_PUSHES",
  "PHONE_UNLOCKS",
  "STAND_HOURS",
  "BREATHING_DISTURBANCES",
  "SLEEP_DISTURBANCE_COUNT",
  "INHALER_USAGE",
  // Category states — the row carries the HealthKit codepoint.
  "MENOPAUSAL_STATE",
  "BLEEDING_AFTER_MENOPAUSE",
  // Category events — the row carries a fixed `value = 1` (one fired event).
  "AUDIO_EXPOSURE_EVENT",
  "BREATHING_DISTURBANCE_EVENT",
  "HIGH_HEART_RATE_EVENT",
  "HYPERTENSION_EVENT",
  "IRREGULAR_RHYTHM_NOTIFICATION",
  "LOW_CARDIO_FITNESS_EVENT",
  "LOW_HEART_RATE_EVENT",
  "WALKING_STEADINESS_EVENT",
  // Closed integer instrument scores — the questionnaire sums whole items.
  "PAIN_NRS",
  "PHQ9_SCORE",
  "GAD7_SCORE",
  "WHO5_SCORE",
  "SCI_SCORE",
  // Integer ordinal / rating scales.
  "RESILIENCE",
  "VISCERAL_FAT",
  // Whole years, as the device reports it.
  "VASCULAR_AGE",
]);
