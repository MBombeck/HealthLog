/**
 * Label key and gating metric for every routed Insights sub-page. Plain
 * data beside `sub-page-metric.ts`, so the tab strip, the settings pill
 * order, the surface registry and the metric catalog read it without
 * importing a client component.
 */
import type { InsightMetric } from "@/lib/insights/metric-availability";
import type { ManagerGroup, SubPageSlug } from "@/lib/insights/sub-page-metric";

/**
 * Slug → (label key, gating metric) mapping. Keeping the metric here
 * means the tab strip and the empty-state gates on each sub-page can
 * stay in sync from a single source of truth — adding a sub-page is
 * one row.
 */
// Pill ORDER is owned by `SUB_PAGE_SLUGS` (which iterates the keys of
// `SUB_PAGE_METRIC`) so adding a new metric is one row in
// `sub-page-metric.ts` and the strip picks it up automatically.
export const SUB_PAGE_TABS: Record<
  SubPageSlug,
  { labelKey: string; metric: InsightMetric }
> = {
  // ── vitals ──
  "blood-pressure": {
    labelKey: "insights.navBloodPressure",
    metric: "BLOOD_PRESSURE_SYS",
  },
  pulse: { labelKey: "insights.navPulse", metric: "PULSE" },
  oxygen: {
    labelKey: "insights.navOxygenSaturation",
    metric: "OXYGEN_SATURATION",
  },
  "body-temperature": {
    labelKey: "insights.navBodyTemperature",
    metric: "BODY_TEMPERATURE",
  },
  "respiratory-rate": {
    labelKey: "insights.navRespiratoryRate",
    metric: "RESPIRATORY_RATE",
  },
  // Pain (0–10 NRS).
  pain: { labelKey: "insights.navPainNrs", metric: "PAIN_NRS" },
  // ── body composition ──
  weight: { labelKey: "insights.navWeight", metric: "WEIGHT" },
  bmi: { labelKey: "insights.navBmi", metric: "BMI" },
  "body-fat": { labelKey: "insights.navBodyFat", metric: "BODY_FAT" },
  "body-water": {
    labelKey: "insights.navTotalBodyWater",
    metric: "TOTAL_BODY_WATER",
  },
  "extracellular-water": {
    labelKey: "insights.navExtracellularWater",
    metric: "EXTRACELLULAR_WATER",
  },
  "intracellular-water": {
    labelKey: "insights.navIntracellularWater",
    metric: "INTRACELLULAR_WATER",
  },
  "nerve-response": {
    labelKey: "insights.navNerveResponseScore",
    metric: "NERVE_RESPONSE_SCORE",
  },
  "bone-mass": { labelKey: "insights.navBoneMass", metric: "BONE_MASS" },
  "fat-free-mass": {
    labelKey: "insights.navFatFreeMass",
    metric: "FAT_FREE_MASS",
  },
  "fat-mass": { labelKey: "insights.navFatMass", metric: "FAT_MASS" },
  "muscle-mass": { labelKey: "insights.navMuscleMass", metric: "MUSCLE_MASS" },
  "visceral-fat": {
    labelKey: "insights.navVisceralFat",
    metric: "VISCERAL_FAT",
  },
  "lean-body-mass": {
    labelKey: "insights.navLeanBodyMass",
    metric: "LEAN_BODY_MASS",
  },
  // Waist circumference + waist-to-height ratio.
  waist: {
    labelKey: "insights.navWaistCircumference",
    metric: "WAIST_CIRCUMFERENCE",
  },
  "waist-to-height": {
    labelKey: "insights.navWaistToHeight",
    metric: "WAIST_TO_HEIGHT",
  },
  // ── activity ──
  steps: {
    labelKey: "insights.navSteps",
    metric: "ACTIVITY_STEPS",
  },
  "active-energy": {
    labelKey: "insights.navActiveEnergy",
    metric: "ACTIVE_ENERGY_BURNED",
  },
  // Workouts pill. Gate is event-driven; the
  // availability helper reads `inputs.hasWorkouts` rather than a
  // `summaries[…].count`.
  workouts: { labelKey: "insights.navWorkouts", metric: "WORKOUTS" },
  "flights-climbed": {
    labelKey: "insights.navFlightsClimbed",
    metric: "FLIGHTS_CLIMBED",
  },
  "walking-distance": {
    labelKey: "insights.navWalkingRunningDistance",
    metric: "WALKING_RUNNING_DISTANCE",
  },
  "walking-steadiness": {
    labelKey: "insights.navWalkingSteadiness",
    metric: "WALKING_STEADINESS",
  },
  "walking-heart-rate": {
    labelKey: "insights.navWalkingHeartRateAverage",
    metric: "WALKING_HEART_RATE_AVERAGE",
  },
  "walking-asymmetry": {
    labelKey: "insights.navWalkingAsymmetry",
    metric: "WALKING_ASYMMETRY",
  },
  "double-support-time": {
    labelKey: "insights.navWalkingDoubleSupport",
    metric: "WALKING_DOUBLE_SUPPORT",
  },
  "step-length": {
    labelKey: "insights.navWalkingStepLength",
    metric: "WALKING_STEP_LENGTH",
  },
  "walking-speed": {
    labelKey: "insights.navWalkingSpeed",
    metric: "WALKING_SPEED",
  },
  // Cardio fitness (VO2 max) + Apple-Health Mobility additions.
  "cardio-fitness": {
    labelKey: "insights.navCardioFitness",
    metric: "VO2_MAX",
  },
  falls: { labelKey: "insights.navFalls", metric: "FALL_COUNT" },
  "six-minute-walk": {
    labelKey: "insights.navSixMinuteWalk",
    metric: "SIX_MINUTE_WALK_DISTANCE",
  },
  "stair-ascent-speed": {
    labelKey: "insights.navStairAscentSpeed",
    metric: "STAIR_ASCENT_SPEED",
  },
  "stair-descent-speed": {
    labelKey: "insights.navStairDescentSpeed",
    metric: "STAIR_DESCENT_SPEED",
  },
  // Grip strength.
  "grip-strength": {
    labelKey: "insights.navGripStrength",
    metric: "GRIP_STRENGTH",
  },
  // ── sleep ──
  sleep: { labelKey: "insights.navSleep", metric: "SLEEP_DURATION" },
  // Sleep breathing-disturbance index.
  "breathing-disturbances": {
    labelKey: "insights.navBreathingDisturbances",
    metric: "BREATHING_DISTURBANCES",
  },
  // ── cardiovascular ──
  "resting-pulse": {
    labelKey: "insights.navRestingHr",
    metric: "RESTING_HEART_RATE",
  },
  hrv: { labelKey: "insights.navHrv", metric: "HEART_RATE_VARIABILITY" },
  "pulse-wave-velocity": {
    labelKey: "insights.navPulseWaveVelocity",
    metric: "PULSE_WAVE_VELOCITY",
  },
  "vascular-age": {
    labelKey: "insights.navVascularAge",
    metric: "VASCULAR_AGE",
  },
  // Cardio recovery (post-exercise HR drop).
  "cardio-recovery": {
    labelKey: "insights.navCardioRecovery",
    metric: "CARDIO_RECOVERY",
  },
  // ── hearing ──
  "environmental-audio": {
    labelKey: "insights.navAudioExposureEnv",
    metric: "AUDIO_EXPOSURE_ENV",
  },
  "headphone-audio": {
    labelKey: "insights.navAudioExposureHeadphone",
    metric: "AUDIO_EXPOSURE_HEADPHONE",
  },
  "audio-events": {
    labelKey: "insights.navAudioExposureEvent",
    metric: "AUDIO_EXPOSURE_EVENT",
  },
  // ── environment ──
  daylight: {
    labelKey: "insights.navTimeInDaylight",
    metric: "TIME_IN_DAYLIGHT",
  },
  "screen-time": {
    labelKey: "insights.navScreenTime",
    metric: "SCREEN_TIME",
  },
  // ── metabolic ──
  "blood-glucose": {
    labelKey: "insights.navBloodGlucose",
    metric: "BLOOD_GLUCOSE",
  },
  ketones: { labelKey: "insights.navBloodKetones", metric: "BLOOD_KETONES" },
  "skin-temperature": {
    labelKey: "insights.navSkinTemperature",
    metric: "SKIN_TEMPERATURE",
  },
  // Overnight wrist temperature.
  "wrist-temperature": {
    labelKey: "insights.navWristTemperature",
    metric: "WRIST_TEMPERATURE",
  },
  // ── mood ──
  mood: { labelKey: "insights.navMood", metric: "MOOD" },
  // ── events ──
  medications: { labelKey: "insights.navMedication", metric: "MEDICATION" },
  // Nutrient intake (hydration + micronutrients).
  nutrients: { labelKey: "insights.navNutrients", metric: "NUTRIENTS" },
};

/**
 * The one name of each group of metrics: its pill and the pill's menu, the
 * catalog heading and the arrangement all read it here.
 */
export const MANAGER_GROUP_LABEL_KEYS: Record<ManagerGroup, string> = {
  vitals: "insights.tabStrip.vitalsParent.label",
  body: "insights.tabStrip.bodyParent.label",
  activity: "insights.tabStrip.activityParent.label",
  sleep: "insights.editMode.groupSleep",
  heart: "insights.tabStrip.heartParent.label",
  hearing: "insights.tabStrip.hearingParent.label",
  environment: "insights.tabStrip.environmentParent.label",
  metabolic: "insights.tabStrip.metabolicParent.label",
  mood: "insights.editMode.groupMood",
  events: "insights.editMode.groupEvents",
};
