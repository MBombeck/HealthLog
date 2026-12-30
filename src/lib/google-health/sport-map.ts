import { ownValue } from "@/lib/own-key";

/**
 * Google Health `Exercise.exerciseType` → HealthLog `WorkoutSportType`. The
 * enum arrives UPPERCASE (`RUNNING`, `STRENGTH_TRAINING`, …); the resolver
 * lowercases + underscores before the lookup, so the keys here are the
 * normalised forms. An unmapped type resolves to the literal `"other"`: the
 * upstream label does NOT survive in `sportType`, and the column read back
 * cannot tell a genuine `OTHER_WORKOUT` from a sport this map has never heard
 * of. What preserves it is `GoogleHealthMappedWorkout.sportTypeRaw`, which the
 * ingest writes verbatim to `Workout.metadata.googleExerciseType`
 * (`sync-workout.ts`) — so a session that shows as "other" can still be traced
 * back to what Google sent, without re-fetching it.
 */
const GOOGLE_HEALTH_EXERCISE_TYPE_MAP: Record<string, string> = {
  walk: "walking",
  walking: "walking",
  treadmill_walk: "walking",
  incline_walk: "walking",
  power_walking: "walking",
  nordic_walking: "walking",
  stroller_walk: "walking",
  walk_with_weights: "walking",
  run: "running",
  running: "running",
  treadmill: "running",
  treadmill_running: "running",
  trail_run: "running",
  incline_run: "running",
  bike: "cycling",
  biking: "cycling",
  cycling: "cycling",
  spinning: "cycling",
  mountain_biking: "cycling",
  mountain_bike: "cycling",
  outdoor_bike: "cycling",
  stationary_bike: "cycling",
  electric_bike: "cycling",
  assault_bike: "cycling",
  hike: "hiking",
  hiking: "hiking",
  backpacking: "hiking",
  rucking: "hiking",
  swim: "swimming",
  swimming: "swimming",
  swimming_pool: "swimming",
  swimming_open_water: "swimming",
  rowing: "rowing",
  rowing_machine: "rowing",
  elliptical: "elliptical",
  stairclimber: "stairClimber",
  stair_climbing: "stairClimber",
  step_training: "stairClimber",
  yoga: "yoga",
  pilates: "mindAndBody",
  meditate: "mindAndBody",
  tai_chi: "mindAndBody",
  stretching: "mindAndBody",
  weights: "strength",
  strength: "strength",
  strength_training: "strength",
  functional_strength_training: "strength",
  weightlifting: "strength",
  powerlifting: "strength",
  free_weights: "strength",
  body_weight: "strength",
  resistance_bands: "strength",
  calisthenics: "strength",
  core_training: "strength",
  workout: "strength",
  hiit: "hiit",
  high_intensity_interval_training: "hiit",
  interval_workout: "hiit",
  interval_training: "hiit",
  tabata_workout: "hiit",
  dance: "dance",
  dancing: "dance",
  golf: "golf",
  badminton: "badminton",
  tennis: "tennis",
  basketball: "basketball",
  soccer: "soccer",
  football: "soccer",
  surfing: "surfing",
  kitesurfing: "surfing",
  windsurfing: "surfing",
  climbing: "climbing",
  rock_climbing: "climbing",
  indoor_climbing: "climbing",
  ice_climbing: "climbing",
  bouldering: "climbing",
  bootcamp: "crossTraining",
  circuit_training: "crossTraining",
  crossfit: "crossTraining",
  cross_training: "crossTraining",
  aerobic_workout: "mixedCardio",
  cardio_workout: "mixedCardio",
  cardio_sculpt: "mixedCardio",
  sport: "mixedCardio",
} as const;

/** Resolve a Google exercise activity type to a canonical sport label. */
export function mapGoogleHealthSportType(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") return "other";
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return (
    ownValue(GOOGLE_HEALTH_EXERCISE_TYPE_MAP, key) ??
    ownValue(GOOGLE_HEALTH_EXERCISE_TYPE_MAP, key.replace(/_/g, "")) ??
    "other"
  );
}
