/**
 * Workout sport-type union.
 *
 * Stored as a TEXT column at the DB layer (see `Workout.sport_type` in
 * `prisma/schema.prisma`) rather than a Postgres enum. Apple alone has
 * 70+ `HKWorkoutActivityType` values and the long tail (paddle / row /
 * ski / etc.) only grows release-on-release. A closed list here gives
 * compile-time exhaustiveness without making every new sport a Postgres
 * migration. Adding a new sport: append the literal to this union and
 * any source-specific code that maps to it (e.g. an HK numeric-code →
 * union entry in `apple-health-mapping.ts`).
 *
 * The initial roster covers ≥98% of typical workouts observed across
 * the open-source Apple Health corpora referenced in the research
 * outline. Anything not in the list lands as `"other"` until promoted
 * to a first-class member.
 */
export const WORKOUT_SPORT_TYPES = [
  "walking",
  "running",
  "cycling",
  "hiking",
  "swimming",
  "rowing",
  "elliptical",
  "stairClimber",
  "yoga",
  "mindAndBody",
  "strength",
  "hiit",
  "dance",
  "golf",
  "badminton",
  "tennis",
  "basketball",
  "soccer",
  "surfing",
  "climbing",
  "crossTraining",
  "mixedCardio",
  "other",
] as const;

export type WorkoutSportType = (typeof WORKOUT_SPORT_TYPES)[number];

export function isWorkoutSportType(value: string): value is WorkoutSportType {
  return WORKOUT_SPORT_TYPES.some((sport) => sport === value);
}
