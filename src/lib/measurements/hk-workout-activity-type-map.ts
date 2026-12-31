/**
 * `HKWorkoutActivityType` → HealthLog `WorkoutSportType` lookup table.
 *
 * Apple's `HKWorkoutActivityType` is an `NS_ENUM(NSUInteger, ...)` with
 * 75+ members at iOS 18. Only the canonical roster surfaced by the
 * Health app export (`workoutActivityType="HKWorkoutActivityType*"`)
 * gets a first-class entry here; anything outside the table falls
 * through to `"other"` — the escape hatch already on the
 * `workoutSportTypeEnum` union in `src/lib/validations/workout.ts`.
 *
 * The buckets are the ones every other workout source uses for the same
 * activity (`src/lib/workouts/__tests__/sport-map-parity.test.ts`): the
 * cross-source duplicate cluster is keyed on the sport, so a session a
 * provider writes to Apple Health and also reports directly is one workout
 * only when both land in the same bucket.
 *
 * Adding a new sport: append the literal to `workoutSportTypeEnum`,
 * then add the HK activity-type entry here. The unit test under
 * `__tests__/hk-workout-activity-type-map.test.ts` enforces that every
 * value referenced here exists in the canonical union.
 *
 * Source: Apple's `HealthKit/HKWorkoutActivityType.h` header (iOS 18
 * SDK) cross-checked against the activity strings observed in
 * open-source Apple Health export corpora — `apple-health-grafana`,
 * `healthkit-to-sqlite`, `apple-health-parser`.
 */
import type { WorkoutSportType } from "@/lib/validations/workout";
import { ownValue } from "@/lib/own-key";

/**
 * Map every known `HKWorkoutActivityType` value (the literal string
 * Apple writes to `Workout.workoutActivityType` in `export.xml`) to a
 * HealthLog sport-type union member. Unknown identifiers fall through
 * to `"other"` at the call site; the parser increments the
 * `workouts.unknownActivityType` counter so operators can spot new
 * iOS releases that introduce a sport this table does not know yet.
 */
export const HK_WORKOUT_ACTIVITY_TYPE_MAP: Record<string, WorkoutSportType> = {
  // ── Endurance ───────────────────────────────────────────────
  HKWorkoutActivityTypeWalking: "walking",
  HKWorkoutActivityTypeRunning: "running",
  HKWorkoutActivityTypeCycling: "cycling",
  HKWorkoutActivityTypeHiking: "hiking",
  HKWorkoutActivityTypeSwimming: "swimming",
  HKWorkoutActivityTypeSwimBikeRun: "crossTraining",
  HKWorkoutActivityTypeRowing: "rowing",
  HKWorkoutActivityTypeElliptical: "elliptical",
  HKWorkoutActivityTypeStairClimbing: "stairClimber",
  HKWorkoutActivityTypeStairs: "stairClimber",
  HKWorkoutActivityTypeStepTraining: "stairClimber",

  // ── Mind & body ─────────────────────────────────────────────
  HKWorkoutActivityTypeYoga: "yoga",
  HKWorkoutActivityTypeMindAndBody: "mindAndBody",
  HKWorkoutActivityTypeFlexibility: "mindAndBody",
  HKWorkoutActivityTypePilates: "mindAndBody",
  HKWorkoutActivityTypeTaiChi: "mindAndBody",
  HKWorkoutActivityTypeBarre: "mindAndBody",
  HKWorkoutActivityTypeCooldown: "mindAndBody",
  HKWorkoutActivityTypePreparationAndRecovery: "mindAndBody",

  // ── Strength ────────────────────────────────────────────────
  HKWorkoutActivityTypeFunctionalStrengthTraining: "strength",
  HKWorkoutActivityTypeTraditionalStrengthTraining: "strength",
  HKWorkoutActivityTypeCoreTraining: "strength",

  // ── High intensity / mixed ─────────────────────────────────
  HKWorkoutActivityTypeHighIntensityIntervalTraining: "hiit",
  HKWorkoutActivityTypeCrossTraining: "crossTraining",
  HKWorkoutActivityTypeMixedCardio: "mixedCardio",
  HKWorkoutActivityTypeMixedMetabolicCardioTraining: "mixedCardio",
  HKWorkoutActivityTypeJumpRope: "hiit",

  // ── Dance ───────────────────────────────────────────────────
  HKWorkoutActivityTypeDance: "dance",
  HKWorkoutActivityTypeDanceInspiredTraining: "dance",
  HKWorkoutActivityTypeSocialDance: "dance",
  HKWorkoutActivityTypeCardioDance: "dance",

  // ── Field & ball sports ─────────────────────────────────────
  HKWorkoutActivityTypeGolf: "golf",
  HKWorkoutActivityTypeTennis: "tennis",
  HKWorkoutActivityTypeBasketball: "basketball",
  HKWorkoutActivityTypeSoccer: "soccer",
  HKWorkoutActivityTypeBadminton: "badminton",
  HKWorkoutActivityTypeRacquetball: "tennis",
  HKWorkoutActivityTypeSquash: "tennis",
  HKWorkoutActivityTypeTableTennis: "tennis",
  HKWorkoutActivityTypePickleball: "tennis",
  HKWorkoutActivityTypePaddleSports: "rowing",
  HKWorkoutActivityTypeClimbing: "climbing",
  // Team sports without a bucket of their own, as every other source has them.
  HKWorkoutActivityTypeAmericanFootball: "other",
  HKWorkoutActivityTypeAustralianFootball: "other",
  HKWorkoutActivityTypeRugby: "other",
  HKWorkoutActivityTypeBaseball: "other",
  HKWorkoutActivityTypeCricket: "other",
  HKWorkoutActivityTypeVolleyball: "other",
  HKWorkoutActivityTypeHandball: "other",
  HKWorkoutActivityTypeHockey: "other",
  HKWorkoutActivityTypeLacrosse: "other",
  HKWorkoutActivityTypeSoftball: "other",

  // ── Snow / ice / water ──────────────────────────────────────
  HKWorkoutActivityTypeDownhillSkiing: "other",
  HKWorkoutActivityTypeCrossCountrySkiing: "other",
  HKWorkoutActivityTypeSnowboarding: "other",
  HKWorkoutActivityTypeSnowSports: "other",
  HKWorkoutActivityTypeSkatingSports: "other",
  HKWorkoutActivityTypeWaterFitness: "swimming",
  HKWorkoutActivityTypeWaterPolo: "swimming",
  HKWorkoutActivityTypeWaterSports: "swimming",
  // Apple files surfing, kitesurfing and windsurfing under this one type.
  HKWorkoutActivityTypeSurfingSports: "surfing",
  HKWorkoutActivityTypeSailing: "other",
  HKWorkoutActivityTypeFishing: "other",

  // ── Wheelchair ──────────────────────────────────────────────
  HKWorkoutActivityTypeWheelchairWalkPace: "walking",
  HKWorkoutActivityTypeWheelchairRunPace: "running",
  HKWorkoutActivityTypeHandCycling: "cycling",

  // ── Misc / catch-all ───────────────────────────────────────
  HKWorkoutActivityTypeBoxing: "other",
  HKWorkoutActivityTypeKickboxing: "other",
  HKWorkoutActivityTypeMartialArts: "other",
  HKWorkoutActivityTypeFencing: "other",
  HKWorkoutActivityTypeArchery: "other",
  HKWorkoutActivityTypeBowling: "other",
  HKWorkoutActivityTypeEquestrianSports: "other",
  HKWorkoutActivityTypeGymnastics: "other",
  HKWorkoutActivityTypeHunting: "other",
  HKWorkoutActivityTypePlay: "other",
  HKWorkoutActivityTypeWrestling: "other",
  HKWorkoutActivityTypeTrackAndField: "other",
  HKWorkoutActivityTypeCurling: "other",
  HKWorkoutActivityTypeDiscSports: "other",
  HKWorkoutActivityTypeFitnessGaming: "other",
  HKWorkoutActivityTypeTransition: "other",
  HKWorkoutActivityTypeUnderwaterDiving: "other",
  HKWorkoutActivityTypeOther: "other",
};

/**
 * The buckets this table used before one activity meant one sport for every
 * source, frozen as they were: an export row stored earlier holds the value
 * here until the stored-sport repair (`src/lib/workouts/stored-sport.ts`) has
 * moved it. Only the types whose bucket changed are listed.
 */
export const HK_SPORT_BEFORE_PARITY: Readonly<
  Record<string, WorkoutSportType>
> = {
  HKWorkoutActivityTypeBadminton: "tennis",
  HKWorkoutActivityTypeBaseball: "tennis",
  HKWorkoutActivityTypeCricket: "tennis",
  HKWorkoutActivityTypeVolleyball: "tennis",
  HKWorkoutActivityTypeHandball: "tennis",
  HKWorkoutActivityTypeHockey: "tennis",
  HKWorkoutActivityTypeLacrosse: "tennis",
  HKWorkoutActivityTypeSoftball: "tennis",
  HKWorkoutActivityTypeAmericanFootball: "soccer",
  HKWorkoutActivityTypeAustralianFootball: "soccer",
  HKWorkoutActivityTypeRugby: "soccer",
  HKWorkoutActivityTypeBoxing: "strength",
  HKWorkoutActivityTypeKickboxing: "strength",
  HKWorkoutActivityTypeMartialArts: "strength",
  HKWorkoutActivityTypeClimbing: "other",
  HKWorkoutActivityTypeSurfingSports: "other",
};

/**
 * `HKWorkoutActivityType.rawValue` → the identifier the export writes, from
 * Apple's `HealthKit/HKWorkoutActivityType.h`. HealthKit hands an app the
 * number and no name, so the number is what the iPhone app can send
 * (`healthKitActivityType` on `POST /api/workouts/batch`).
 */
const HK_ACTIVITY_TYPE_NAMES: Readonly<Record<number, string>> = {
  1: "AmericanFootball",
  2: "Archery",
  3: "AustralianFootball",
  4: "Badminton",
  5: "Baseball",
  6: "Basketball",
  7: "Bowling",
  8: "Boxing",
  9: "Climbing",
  10: "Cricket",
  11: "CrossTraining",
  12: "Curling",
  13: "Cycling",
  14: "Dance",
  15: "DanceInspiredTraining",
  16: "Elliptical",
  17: "EquestrianSports",
  18: "Fencing",
  19: "Fishing",
  20: "FunctionalStrengthTraining",
  21: "Golf",
  22: "Gymnastics",
  23: "Handball",
  24: "Hiking",
  25: "Hockey",
  26: "Hunting",
  27: "Lacrosse",
  28: "MartialArts",
  29: "MindAndBody",
  30: "MixedMetabolicCardioTraining",
  31: "PaddleSports",
  32: "Play",
  33: "PreparationAndRecovery",
  34: "Racquetball",
  35: "Rowing",
  36: "Rugby",
  37: "Running",
  38: "Sailing",
  39: "SkatingSports",
  40: "SnowSports",
  41: "Soccer",
  42: "Softball",
  43: "Squash",
  44: "StairClimbing",
  45: "SurfingSports",
  46: "Swimming",
  47: "TableTennis",
  48: "Tennis",
  49: "TrackAndField",
  50: "TraditionalStrengthTraining",
  51: "Volleyball",
  52: "Walking",
  53: "WaterFitness",
  54: "WaterPolo",
  55: "WaterSports",
  56: "Wrestling",
  57: "Yoga",
  58: "Barre",
  59: "CoreTraining",
  60: "CrossCountrySkiing",
  61: "DownhillSkiing",
  62: "Flexibility",
  63: "HighIntensityIntervalTraining",
  64: "JumpRope",
  65: "Kickboxing",
  66: "Pilates",
  67: "Snowboarding",
  68: "Stairs",
  69: "StepTraining",
  70: "WheelchairWalkPace",
  71: "WheelchairRunPace",
  72: "TaiChi",
  73: "MixedCardio",
  74: "HandCycling",
  75: "DiscSports",
  76: "FitnessGaming",
  77: "CardioDance",
  78: "SocialDance",
  79: "Pickleball",
  80: "Cooldown",
  82: "SwimBikeRun",
  83: "Transition",
  84: "UnderwaterDiving",
  3000: "Other",
};

/** The export's identifier for a raw value, or null for one Apple added since. */
export function hkActivityTypeIdentifier(rawValue: number): string | null {
  const name = HK_ACTIVITY_TYPE_NAMES[rawValue];
  return name === undefined ? null : `HKWorkoutActivityType${name}`;
}

/**
 * Resolve a `WorkoutSportType` for the given `HKWorkoutActivityType`
 * identifier string. Returns `"other"` and a falsy `known` flag for
 * identifiers outside the table so the call site can increment its
 * `unknownActivityType` counter without losing the row.
 */
export function resolveHkWorkoutSportType(activityType: string): {
  sportType: WorkoutSportType;
  known: boolean;
} {
  const sportType = ownValue(HK_WORKOUT_ACTIVITY_TYPE_MAP, activityType);
  if (sportType) return { sportType, known: true };
  return { sportType: "other", known: false };
}
