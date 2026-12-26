/**
 * Health Connect exercise types onto the canonical sport set.
 *
 * Health Connect numbers exercise types twice, and the two numberings do not
 * agree:
 *
 * - The Jetpack client (`androidx.health.connect:connect-client`) exposes
 *   `ExerciseSessionRecord.EXERCISE_TYPE_*`. That is what the Android sync app
 *   reads and sends (`ExerciseSessionRecord.exerciseType`): walking is 79,
 *   running 56, hiking 37, pool swimming 74.
 * - The platform module stores `ExerciseSessionType.EXERCISE_SESSION_TYPE_*`
 *   in its own database, and the Health Connect export is a copy of that
 *   database (`exercise_session_record_table.exercise_type`): walking is 53,
 *   running 33, hiking 21, pool swimming 49.
 *
 * Every code is therefore read together with the numbering it came in
 * ({@link HcExerciseTypeScheme}). The sport table is keyed on the Jetpack
 * constants; a platform code is first translated to its Jetpack twin, the way
 * the client library itself converts them (`toSdkExerciseSessionType` in
 * `impl/platform/records/IntDefMappings.kt`, unknown codes to
 * `EXERCISE_TYPE_OTHER_WORKOUT`).
 *
 * Sources, read from androidx-main at 7ab584f2ee1c (connect-client 1.1.0 is
 * the current stable release; the constants have not moved since 1.0.0):
 * - `health/connect/connect-client/src/main/java/androidx/health/connect/
 *   client/records/ExerciseSessionRecord.kt`, the companion constants.
 * - AOSP `packages/modules/HealthFitness/framework/java/android/health/
 *   connect/datatypes/ExerciseSessionType.java` for the platform numbering.
 *
 * The other enums Health Connect hands over (sleep stage, meal type,
 * menstruation flow, relation to meal, device type) carry the same numbers in
 * both numberings, so only the exercise type needs this.
 */

/** The numbering an exercise type code arrived in. */
export type HcExerciseTypeScheme = "androidx" | "platform";

/** `Workout.metadata` key naming the numbering of `healthConnectExerciseType`. */
export const HC_EXERCISE_TYPE_SCHEME_KEY = "healthConnectExerciseTypeScheme";

/**
 * `ExerciseSessionRecord.EXERCISE_TYPE_*` onto the canonical sport set, every
 * constant the client defines. The buckets are the ones every other source
 * uses for the same activity (`src/lib/workouts/__tests__/sport-map-parity.test.ts`),
 * because the cross-source duplicate cluster is keyed on the sport. A
 * constant with no canonical counterpart (sailing, fencing, skiing, ...) is
 * listed as `other`, so a missing row is a mistake the parity test catches,
 * not a decision.
 */
export const ANDROIDX_SPORT: Readonly<Record<number, string>> = {
  0: "other", // OTHER_WORKOUT
  2: "badminton", // BADMINTON
  4: "other", // BASEBALL
  5: "basketball", // BASKETBALL
  8: "cycling", // BIKING
  9: "cycling", // BIKING_STATIONARY
  10: "crossTraining", // BOOT_CAMP
  11: "other", // BOXING
  13: "strength", // CALISTHENICS
  14: "other", // CRICKET
  16: "dance", // DANCING
  25: "elliptical", // ELLIPTICAL
  26: "mixedCardio", // EXERCISE_CLASS
  27: "other", // FENCING
  28: "other", // FOOTBALL_AMERICAN
  29: "other", // FOOTBALL_AUSTRALIAN
  31: "other", // FRISBEE_DISC
  32: "golf", // GOLF
  33: "mindAndBody", // GUIDED_BREATHING
  34: "other", // GYMNASTICS
  35: "other", // HANDBALL
  36: "hiit", // HIGH_INTENSITY_INTERVAL_TRAINING
  37: "hiking", // HIKING
  38: "other", // ICE_HOCKEY
  39: "other", // ICE_SKATING
  44: "other", // MARTIAL_ARTS
  46: "rowing", // PADDLING
  47: "other", // PARAGLIDING
  48: "mindAndBody", // PILATES
  50: "tennis", // RACQUETBALL
  51: "crossTraining", // ROCK_CLIMBING
  52: "other", // ROLLER_HOCKEY
  53: "rowing", // ROWING
  54: "rowing", // ROWING_MACHINE
  55: "other", // RUGBY
  56: "running", // RUNNING
  57: "running", // RUNNING_TREADMILL
  58: "other", // SAILING
  59: "other", // SCUBA_DIVING
  60: "other", // SKATING
  61: "other", // SKIING
  62: "other", // SNOWBOARDING
  63: "hiking", // SNOWSHOEING
  64: "soccer", // SOCCER
  65: "other", // SOFTBALL
  66: "tennis", // SQUASH
  68: "stairClimber", // STAIR_CLIMBING
  69: "stairClimber", // STAIR_CLIMBING_MACHINE
  70: "strength", // STRENGTH_TRAINING
  71: "mindAndBody", // STRETCHING
  72: "other", // SURFING
  73: "swimming", // SWIMMING_OPEN_WATER
  74: "swimming", // SWIMMING_POOL
  75: "tennis", // TABLE_TENNIS
  76: "tennis", // TENNIS
  78: "other", // VOLLEYBALL
  79: "walking", // WALKING
  80: "swimming", // WATER_POLO
  81: "strength", // WEIGHTLIFTING
  82: "other", // WHEELCHAIR
  83: "yoga", // YOGA
};

/**
 * Platform `ExerciseSessionType` onto the Jetpack constant of the same name,
 * every value the platform defines. `UNKNOWN` (0) has no Jetpack twin and,
 * like any code missing here, becomes `OTHER_WORKOUT`.
 */
export const PLATFORM_TO_ANDROIDX: Readonly<Record<number, number>> = {
  1: 2, // BADMINTON
  2: 4, // BASEBALL
  3: 5, // BASKETBALL
  4: 8, // BIKING
  5: 9, // BIKING_STATIONARY
  6: 10, // BOOT_CAMP
  7: 11, // BOXING
  8: 13, // CALISTHENICS
  9: 14, // CRICKET
  10: 16, // DANCING
  11: 26, // EXERCISE_CLASS
  12: 27, // FENCING
  13: 28, // FOOTBALL_AMERICAN
  14: 29, // FOOTBALL_AUSTRALIAN
  15: 31, // FRISBEE_DISC
  16: 32, // GOLF
  17: 33, // GUIDED_BREATHING
  18: 34, // GYMNASTICS
  19: 35, // HANDBALL
  20: 36, // HIGH_INTENSITY_INTERVAL_TRAINING
  21: 37, // HIKING
  22: 38, // ICE_HOCKEY
  23: 39, // ICE_SKATING
  24: 44, // MARTIAL_ARTS
  25: 46, // PADDLING
  26: 47, // PARAGLIDING
  27: 48, // PILATES
  28: 50, // RACQUETBALL
  29: 51, // ROCK_CLIMBING
  30: 52, // ROLLER_HOCKEY
  31: 53, // ROWING
  32: 55, // RUGBY
  33: 56, // RUNNING
  34: 57, // RUNNING_TREADMILL
  35: 58, // SAILING
  36: 59, // SCUBA_DIVING
  37: 60, // SKATING
  38: 61, // SKIING
  39: 62, // SNOWBOARDING
  40: 63, // SNOWSHOEING
  41: 64, // SOCCER
  42: 65, // SOFTBALL
  43: 66, // SQUASH
  44: 68, // STAIR_CLIMBING
  45: 70, // STRENGTH_TRAINING
  46: 71, // STRETCHING
  47: 72, // SURFING
  48: 73, // SWIMMING_OPEN_WATER
  49: 74, // SWIMMING_POOL
  50: 75, // TABLE_TENNIS
  51: 76, // TENNIS
  52: 78, // VOLLEYBALL
  53: 79, // WALKING
  54: 80, // WATER_POLO
  55: 81, // WEIGHTLIFTING
  56: 82, // WHEELCHAIR
  57: 83, // YOGA
  58: 0, // OTHER_WORKOUT
  59: 69, // STAIR_CLIMBING_MACHINE
  60: 25, // ELLIPTICAL
  61: 54, // ROWING_MACHINE
};

/**
 * Resolve a Health Connect exercise type, in the numbering it arrived in, to a
 * canonical sport label. Anything unreadable or unmapped is `other`; the raw
 * code is kept on the workout's metadata (`healthConnectExerciseType`, with
 * its numbering under {@link HC_EXERCISE_TYPE_SCHEME_KEY}), so the mapping
 * stays reversible.
 */
export function mapHealthConnectSportType(
  exerciseType: unknown,
  scheme: HcExerciseTypeScheme,
): string {
  if (typeof exerciseType !== "number" || !Number.isInteger(exerciseType)) {
    return "other";
  }
  const code =
    scheme === "platform"
      ? (PLATFORM_TO_ANDROIDX[exerciseType] ?? 0)
      : exerciseType;
  return ANDROIDX_SPORT[code] ?? "other";
}

/**
 * The sport the table before the numbering was recorded wrote for a code. It
 * read every code as a platform one, whichever numbering it came in, and it is
 * frozen here as it was: a stored row without
 * {@link HC_EXERCISE_TYPE_SCHEME_KEY} holds this value, not what
 * {@link mapHealthConnectSportType} answers today, because the buckets of the
 * current table move when a source's sport is filed differently. A repair that
 * re-sports a row only while it still holds "what the old table wrote"
 * compares against {@link legacyWrittenHealthConnectSport}; reading the
 * current table there would miss every code whose platform bucket has moved
 * since (Jetpack elliptical 25 is platform paddling, written as `other`).
 */
const LEGACY_WRITTEN_SPORT: Readonly<Record<number, string>> = {
  1: "badminton",
  3: "basketball",
  4: "cycling",
  5: "cycling",
  6: "crossTraining",
  8: "strength",
  10: "dance",
  11: "mixedCardio",
  16: "golf",
  17: "mindAndBody",
  20: "hiit",
  21: "hiking",
  27: "mindAndBody",
  31: "rowing",
  33: "running",
  34: "running",
  41: "soccer",
  44: "stairClimber",
  45: "strength",
  46: "mindAndBody",
  48: "swimming",
  49: "swimming",
  51: "tennis",
  53: "walking",
  55: "strength",
  57: "yoga",
  58: "other",
  59: "stairClimber",
  60: "elliptical",
  61: "rowing",
};

/** What the old table wrote for a stored code; `other` for any it did not list. */
export function legacyWrittenHealthConnectSport(code: number): string {
  return LEGACY_WRITTEN_SPORT[code] ?? "other";
}

/** Every code the platform defines, `UNKNOWN` (0) included. */
const PLATFORM_CODES: ReadonlySet<number> = new Set([
  0,
  ...Object.keys(PLATFORM_TO_ANDROIDX).map(Number),
]);

/**
 * Every `EXERCISE_TYPE_*` constant the Jetpack client defines. Each platform
 * value has its Jetpack twin and the client has no constant without one, so
 * the twins plus `OTHER_WORKOUT` are the whole set (checked against
 * `ExerciseSessionRecord.kt` in the test).
 */
const ANDROIDX_CODES: ReadonlySet<number> = new Set([
  0,
  ...Object.values(PLATFORM_TO_ANDROIDX),
]);

/**
 * The numbering a stored code must have come in, judged from the code alone,
 * or null when both numberings define it.
 *
 * The Jetpack client hands an app only the constants it defines (a platform
 * value it does not know becomes `OTHER_WORKOUT`), and an export holds only
 * platform values, which end at 61. So a code only Jetpack defines (walking
 * 79, pool swimming 74, strength training 70, ...) came through the sync, and
 * a code only the platform defines (1, 3, 6, ...) came from an export. A code
 * both define names a different sport in each (platform 56 is wheelchair,
 * Jetpack 56 is running) and stays undecided: the row holds nothing else that
 * tells the two paths apart.
 */
export function decisiveHealthConnectScheme(
  code: number,
): HcExerciseTypeScheme | null {
  const platform = PLATFORM_CODES.has(code);
  const androidx = ANDROIDX_CODES.has(code);
  if (androidx && !platform) return "androidx";
  if (platform && !androidx) return "platform";
  return null;
}

/** Every code {@link decisiveHealthConnectScheme} decides, ascending. */
export function decisiveHealthConnectCodes(): number[] {
  return [...new Set([...PLATFORM_CODES, ...ANDROIDX_CODES])]
    .filter((code) => decisiveHealthConnectScheme(code) !== null)
    .sort((a, b) => a - b);
}
