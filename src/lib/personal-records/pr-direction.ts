/**
 * MeasurementType → PersonalRecordDirection resolver.
 *
 * Stored vocabulary is `MAX` (higher is the record) or `MIN` (lower is
 * the record). A `null` return value means "this metric does not have
 * a PersonalRecord" — the future detection worker short-circuits on
 * those types so it never writes a row that has ambiguous semantics.
 *
 * Buckets (full rationale in W8d implementation outline §5):
 *
 *   MAX direction:
 *     * Activity & daylight — more is the achievement.
 *     * VO2 max, HRV, fat-free / muscle mass, total body water,
 *       bone mass — biomarkers where a higher value is the goal. HRV keeps
 *       one record, on the account's HRV measure (`hrv-measure.ts`).
 *
 *   MIN direction:
 *     * Resting heart rate — lower = better cardiovascular fitness.
 *     * Body fat, fat mass, visceral fat — composition metrics
 *       where lower is the goal.
 *     * Vascular age, pulse-wave velocity — lower = healthier
 *       arteries.
 *     * Audio exposure — lower = less hearing damage. The "record"
 *       is the quietest day (kept here for symmetry; the detection
 *       worker can still flag a too-loud day separately).
 *
 *   null (no PR):
 *     * Blood pressure (high reading isn't an achievement; low can
 *       also be clinically bad), blood glucose (extremes both ways),
 *       body & skin temperature (homeostatic, not a goal), pulse
 *       (spot-reading), oxygen saturation (homeostatic), sleep duration
 *       (longer is not strictly better), fat-free mass when treated
 *       as a derived (weight − fat) value with the same ambiguity.
 *
 *   user-goal direction (v1.34):
 *     * Weight and BMI have no intrinsic direction, which is why they
 *       returned `null` from v1.5.5 until now. They do have the user's
 *       OWN direction once a weight target exists in
 *       `User.thresholdsJson`, so the resolver takes a context carrying
 *       it and answers MIN / MAX accordingly. No target, or a reading
 *       already inside the band, still returns `null` — the direction is
 *       read off the person's stated goal, never guessed from height.
 *
 * Adding a new MeasurementType: place it in `RECORD_AXIS` below. The
 * drift-guard test in `__tests__/pr-direction.test.ts` asserts every
 * canonical enum value lands in exactly one branch.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { PersonalRecordDirection } from "@/generated/prisma/client";
import { weightTargetPosition } from "@/lib/targets/weight-trend";
import type { HrvMeasure } from "@/lib/measurements/hrv-measure";

/**
 * v1.34 — the user-goal facts the resolver needs for the goal-dependent
 * metrics. Every other axis is goal-independent and ignores it.
 */
export interface PRDirectionContext {
  /**
   * Which way the user's OWN weight target points, resolved by
   * `resolveWeightGoalDirection` from `User.thresholdsJson` plus their latest
   * reading. `null` when no target is set, the reading is missing, or the
   * reading already sits inside the band — in all three cases weight and BMI
   * keep the historical "no record direction" answer.
   */
  weightGoal: "lower" | "higher" | null;
  /**
   * The account's HRV measure (`readPrimaryHrvMeasure`): the one HRV record
   * is kept on it, so an account with both measures never holds two, and an
   * RMSSD-only account holds one. `null` with neither.
   */
  hrvMeasure: HrvMeasure | null;
}

/**
 * Resolve the weight goal direction from the user's own target band and their
 * latest weight.
 *
 * Above the band → the goal is downward → the record is the lowest reading.
 * Below the band → upward. Inside the band → no direction: the person is where
 * they said they wanted to be, and neither end of the scale is an achievement
 * from there. No target → no direction, because inferring one from height or
 * population norms is the fabrication this release removes.
 *
 * Pure; the worker owns the reads.
 */
export function resolveWeightGoalDirection(
  target: { min: number; max: number } | null,
  latestWeightKg: number | null,
): "lower" | "higher" | null {
  // Same placement the weight tile's trend colour reads, so a record and an
  // arrow can never disagree about which side of the target a person is on.
  const position = weightTargetPosition(target, latestWeightKg);
  if (position === "above") return "lower";
  if (position === "below") return "higher";
  return null;
}

/**
 * Which way each measurement type's record points: `max` and `min` are the
 * stored directions, `goal` follows the person's own target (weight and
 * BMI), `hrv` is a higher-is-better record on the account's HRV measure
 * only, `none` has no record. A `Record` over the enum, so a new
 * MeasurementType does not compile until it is placed here.
 */
type RecordAxis = "max" | "min" | "goal" | "hrv" | "none";

const RECORD_AXIS: Record<MeasurementType, RecordAxis> = {
  // MAX direction — higher value is the record.
  ACTIVITY_STEPS: "max",
  ACTIVE_ENERGY_BURNED: "max",
  FLIGHTS_CLIMBED: "max",
  WALKING_RUNNING_DISTANCE: "max",
  WHEELCHAIR_PUSHES: "max",
  WHEELCHAIR_DISTANCE: "max",
  VO2_MAX: "max",
  HEART_RATE_VARIABILITY: "hrv",
  TOTAL_BODY_WATER: "max",
  BONE_MASS: "max",
  MUSCLE_MASS: "max",
  TIME_IN_DAYLIGHT: "max",
  // v1.44 — the activity rings: more exercise, standing and mindful
  // minutes (and more stood hours) are the goal, as Apple frames them.
  EXERCISE_MINUTES: "max",
  // Intensity minutes from Garmin and Withings, the WHO activity measure.
  MODERATE_ACTIVITY_MINUTES: "max",
  VIGOROUS_ACTIVITY_MINUTES: "max",
  STAND_MINUTES: "max",
  STAND_HOURS: "max",
  MINDFUL_MINUTES: "max",
  // v1.4.30 — walking steadiness on a 0-100 scale; Apple's own
  // Mobility section treats higher as the achievement (the
  // recovery direction from a low-steadiness window).
  WALKING_STEADINESS: "max",
  // v1.5.5 — lean body mass is the muscle-mass-adjacent body-comp
  // axis where higher is the goal.
  LEAN_BODY_MASS: "max",
  // v1.5.5 — walking speed, the "sixth vital sign" of older-adult
  // medicine; faster gait is the fitter result, as Apple's Mobility frames it.
  WALKING_SPEED: "max",
  // v1.10.0 — cardio recovery (a larger one-minute HR drop is the
  // fitter result), six-minute-walk distance (the classic endurance
  // achievement), and the stair gait speeds (faster climb/descent =
  // more leg strength + mobility) all read MAX.
  CARDIO_RECOVERY: "max",
  SIX_MINUTE_WALK_DISTANCE: "max",
  STAIR_ASCENT_SPEED: "max",
  STAIR_DESCENT_SPEED: "max",
  // v1.25 — grip strength is a clean strength-achievement axis (higher is the
  // record), the strength limb of the EWGSOP2 sarcopenia algorithm.
  GRIP_STRENGTH: "max",

  // MIN direction — lower value is the record.
  RESTING_HEART_RATE: "min",
  BODY_FAT: "min",
  FAT_MASS: "min",
  VISCERAL_FAT: "min",
  VASCULAR_AGE: "min",
  PULSE_WAVE_VELOCITY: "min",
  AUDIO_EXPOSURE_ENV: "min",
  AUDIO_EXPOSURE_HEADPHONE: "min",
  // v1.5.5 — gait asymmetry + double-support percentages: Apple's
  // Mobility section frames lower as the achievement (more
  // symmetric gait + shorter double-support fraction = healthier).
  WALKING_ASYMMETRY: "min",
  WALKING_DOUBLE_SUPPORT: "min",
  // v1.10.0 — fall count and the sleep-breathing-disturbance index
  // both read MIN: the "record" is the day/night with the fewest
  // events, and fewer is unambiguously the goal.
  FALL_COUNT: "min",
  BREATHING_DISTURBANCES: "min",
  // v1.12.8 — the per-night sleep disturbance count reads MIN: the
  // "record" is the night with the fewest disturbances, and fewer is
  // unambiguously the goal (mirrors BREATHING_DISTURBANCES).
  SLEEP_DISTURBANCE_COUNT: "min",

  // v1.34 — weight + BMI are goal-dependent, and the goal finally has a
  // source the worker can read: the target the user set on `/targets`
  // (`User.thresholdsJson`). With one on file the record direction is the
  // direction of their OWN goal — lowest reading when they are working
  // down, highest when they are working up. Without a target, or while
  // they sit inside their band, both stay `null` exactly as they have
  // since v1.5.5: a record direction is not something to guess at from
  // height or a population norm.
  WEIGHT: "goal",
  BODY_MASS_INDEX: "goal",

  // Explicitly no PersonalRecord (see above); ketones follow a clinician's plan.
  BLOOD_PRESSURE_SYS: "none",
  BLOOD_PRESSURE_DIA: "none",
  BLOOD_GLUCOSE: "none",
  BLOOD_KETONES: "none",
  BODY_TEMPERATURE: "none",
  SKIN_TEMPERATURE: "none",
  PULSE: "none",
  OXYGEN_SATURATION: "none",
  SLEEP_DURATION: "none",
  FAT_FREE_MASS: "none",
  // Resting energy follows body size, not effort.
  BASAL_ENERGY_BURNED: "none",
  // v1.4.30 — audio-exposure events fire on a threshold-cross, not on a
  // goal axis; a "fewest loud days" record reads better as a streak.
  AUDIO_EXPOSURE_EVENT: "none",
  // v1.5.5 — homeostatic / display-only metrics. Respiratory rate
  // is goal-neutral (homeostatic) and walking HR average is fitness
  // dependent without a clean direction (a higher value can be
  // either ill or harder-effort).
  RESPIRATORY_RATE: "none",
  WALKING_HEART_RATE_AVERAGE: "none",
  // v1.5.5 — step length follows height, not fitness, and a very long
  // stride can be an unsafe overstride: no clean goal axis.
  WALKING_STEP_LENGTH: "none",
  // v1.10.0 — wrist temperature is homeostatic, a baseline deviation.
  WRIST_TEMPERATURE: "none",
  // v1.10.0 — categorical events (WX-B). Device-flagged EVENT rows are
  // discrete occurrences (value is always 1), never a goal axis: a record
  // for a health notification would be meaningless and alarming.
  IRREGULAR_RHYTHM_NOTIFICATION: "none",
  // v1.44 — AFib burden is an awareness signal from a certified feature,
  // and a State of Mind valence is a self-report of how a moment felt.
  // Neither is a goal axis a record could celebrate.
  AFIB_BURDEN: "none",
  STATE_OF_MIND_VALENCE: "none",
  // v1.44 — room climate describes a room, not a person's effort.
  INDOOR_CO2: "none",
  INDOOR_TEMPERATURE: "none",
  INDOOR_HUMIDITY: "none",
  HIGH_HEART_RATE_EVENT: "none",
  LOW_HEART_RATE_EVENT: "none",
  HYPERTENSION_EVENT: "none",
  LOW_CARDIO_FITNESS_EVENT: "none",
  WALKING_STEADINESS_EVENT: "none",
  MENOPAUSAL_STATE: "none",
  BLEEDING_AFTER_MENOPAUSE: "none",
  INSULIN_DELIVERY: "none",
  INHALER_USAGE: "none",
  FEV1: "none",
  FVC: "none",
  PEAK_EXPIRATORY_FLOW: "none",
  BREATHING_DISTURBANCE_EVENT: "none",
  // v1.10.0 — computed scores: a record on a derived composite would
  // double-count the records of its own inputs.
  RECOVERY_SCORE: "none",
  STRESS_SCORE: "none",
  STRAIN_SCORE: "none",
  // RMSSD is HRV like SDNN: the record sits on the account's measure.
  HRV_RMSSD: "hrv",
  // v1.11.0 — WHOOP-native score classes: device-derived composites, not a
  // goal axis (day-strain is neither good nor bad, sleep need a
  // recommendation).
  DAY_STRAIN: "none",
  WORKOUT_STRAIN: "none",
  // Apple effort and the sport quantities (#1415) describe a session, not
  // a goal axis.
  WORKOUT_EFFORT_SCORE: "none",
  ESTIMATED_WORKOUT_EFFORT_SCORE: "none",
  PHYSICAL_EFFORT: "none",
  CYCLING_DISTANCE: "none",
  ROWING_DISTANCE: "none",
  ROWING_SPEED: "none",
  RUNNING_SPEED: "none",
  RUNNING_POWER: "none",
  RUNNING_GROUND_CONTACT_TIME: "none",
  RUNNING_VERTICAL_OSCILLATION: "none",
  RUNNING_STRIDE_LENGTH: "none",
  SLEEP_PERFORMANCE: "none",
  SLEEP_EFFICIENCY: "none",
  SLEEP_CONSISTENCY: "none",
  SLEEP_NEED: "none",
  // A felt rating, not a performance: no best night to beat.
  SLEEP_QUALITY_SELF: "none",
  SLEEP_DEBT: "none",
  // Therapy figures: no best night, and no direction to read into them.
  PAP_USAGE: "none",
  PAP_AHI: "none",
  PAP_LEAK: "none",
  PAP_PRESSURE: "none",
  // Phone usage: neither direction is a personal best.
  SCREEN_TIME: "none",
  SCREEN_TIME_EVENING: "none",
  PHONE_UNLOCKS: "none",
  ENERGY_EXPENDITURE_KJ: "none",
  // v1.12.8 — the daily average / max heart rate are whole-cycle
  // aggregates without a clean goal axis: a higher value can mean either
  // a harder-effort day or an ailing one, exactly like the
  // WALKING_HEART_RATE_AVERAGE case above. Defer to a null PR direction.
  AVERAGE_HEART_RATE: "none",
  MAX_HEART_RATE: "none",
  // v1.17.1 — Polar-native recovery / strain components. ANS_CHARGE is a
  // baseline-relative autonomic deviation (homeostatic, not a goal axis) and
  // CARDIO_LOAD is a device-derived cardiovascular-load composite — neither a
  // higher nor a lower value is an achievement, so they stay null like the
  // other device-derived scores (DAY_STRAIN).
  ANS_CHARGE: "none",
  CARDIO_LOAD: "none",
  // Garmin's day scores and the bridged training figures are
  // device composites without a goal axis, like the ones above.
  BODY_BATTERY: "none",
  STRESS_LEVEL: "none",
  TRAINING_READINESS: "none",
  ACUTE_TRAINING_LOAD: "none",
  // v1.17.1 — Oura coverage. The Sleep Score is a nightly derived composite
  // and the body-temperature deviation a homeostatic signed offset centred
  // on 0: neither has a goal axis, so both stay null like the set above.
  SLEEP_SCORE: "none",
  BODY_TEMPERATURE_DEVIATION: "none",
  // v1.19.0 — Oura resilience. An ordinal-encoded categorical band
  // (limited=1 … exceptional=5) recomputed daily from recovery / stress
  // inputs — a derived composite with no clean goal axis, so it stays null
  // like the other device-derived scores.
  RESILIENCE: "none",
  // v1.25 — clinical-signals wave. The mental-health screener totals are
  // deliberately NOT gamified (no streaks / "best score" framing around a
  // depression / anxiety screen — research safety rule). Pain NRS is a
  // symptom, not an achievement axis. Waist circumference + waist-to-height
  // are goal-dependent like WEIGHT (a lower waist is a goal for some, not
  // all). All defer to a null PR direction.
  PHQ9_SCORE: "none",
  GAD7_SCORE: "none",
  // v1.27.9 — WHO-5 / SCI screening totals follow the same no-gamification
  // safety rule (no streaks / "best score" framing around a screener).
  WHO5_SCORE: "none",
  SCI_SCORE: "none",
  PAIN_NRS: "none",
  WAIST_CIRCUMFERENCE: "none",
  WAIST_TO_HEIGHT: "none",
  // The body-water split has no better end: more water outside the cells can
  // be retained fluid. The nerve reading is a screening value, not a record.
  EXTRACELLULAR_WATER: "none",
  INTRACELLULAR_WATER: "none",
  NERVE_RESPONSE_SCORE: "none",
};

export function getPRDirection(
  metricType: MeasurementType,
  context: PRDirectionContext,
): PersonalRecordDirection | null {
  switch (RECORD_AXIS[metricType]) {
    case "max":
      return PersonalRecordDirection.MAX;
    case "min":
      return PersonalRecordDirection.MIN;
    case "goal":
      if (context.weightGoal === "lower") return PersonalRecordDirection.MIN;
      if (context.weightGoal === "higher") return PersonalRecordDirection.MAX;
      return null;
    case "hrv":
      return context.hrvMeasure === metricType
        ? PersonalRecordDirection.MAX
        : null;
    case "none":
      return null;
  }
}

/**
 * Convenience predicate for the detection worker:
 * `if (!isPRTrackable(type, ctx)) return;` keeps the worker from writing
 * rows that wouldn't have a defined direction anyway.
 */
export function isPRTrackable(
  metricType: MeasurementType,
  context: PRDirectionContext,
): boolean {
  return getPRDirection(metricType, context) !== null;
}
