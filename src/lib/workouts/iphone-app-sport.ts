/**
 * What the iPhone app writes into `sportType` for a HealthKit activity.
 *
 * Every app build so far folds `HKWorkoutActivityType` onto the sport enum
 * with a table of its own and sends only the result, so the server cannot see
 * which activity a workout was: the app's `other` is climbing, squash or
 * kayaking alike. A build that also sends the raw type
 * (`healthKitActivityType`) is mapped by the server instead
 * (`resolveHkWorkoutSportType`), and this table does not apply to it.
 *
 * The table is a copy of `WorkoutHealthKitMapping.sportTypeByActivity` in the
 * iPhone app, frozen: released builds cannot change what they send. The
 * parity test holds it against the server's own table, so an activity the two
 * file differently is a decision on record.
 */
import {
  HK_SPORT_BEFORE_PARITY,
  HK_WORKOUT_ACTIVITY_TYPE_MAP,
  resolveHkWorkoutSportType,
} from "@/lib/measurements/hk-workout-activity-type-map";
import { ownValue } from "@/lib/own-key";
import type { WorkoutSportType } from "@/lib/validations/workout";

const HK = "HKWorkoutActivityType";

/** The app's table; every activity not listed is sent as `other`. */
export const IPHONE_APP_SPORT: Readonly<Record<string, WorkoutSportType>> = {
  [`${HK}Walking`]: "walking",
  [`${HK}Running`]: "running",
  [`${HK}Cycling`]: "cycling",
  [`${HK}Hiking`]: "hiking",
  [`${HK}Swimming`]: "swimming",
  [`${HK}SwimBikeRun`]: "swimming",
  [`${HK}WaterFitness`]: "swimming",
  [`${HK}Rowing`]: "rowing",
  [`${HK}Elliptical`]: "elliptical",
  [`${HK}StairClimbing`]: "stairClimber",
  [`${HK}Stairs`]: "stairClimber",
  [`${HK}StepTraining`]: "stairClimber",
  [`${HK}Yoga`]: "yoga",
  [`${HK}MindAndBody`]: "mindAndBody",
  [`${HK}Pilates`]: "mindAndBody",
  [`${HK}Barre`]: "mindAndBody",
  [`${HK}Flexibility`]: "mindAndBody",
  [`${HK}TraditionalStrengthTraining`]: "strength",
  [`${HK}FunctionalStrengthTraining`]: "strength",
  [`${HK}HighIntensityIntervalTraining`]: "hiit",
  [`${HK}CardioDance`]: "dance",
  [`${HK}SocialDance`]: "dance",
  [`${HK}Golf`]: "golf",
  [`${HK}Tennis`]: "tennis",
  [`${HK}Basketball`]: "basketball",
  [`${HK}Soccer`]: "soccer",
  [`${HK}CrossTraining`]: "crossTraining",
  [`${HK}MixedCardio`]: "mixedCardio",
  [`${HK}Badminton`]: "badminton",
  [`${HK}CoreTraining`]: "strength",
  [`${HK}Cooldown`]: "mindAndBody",
  [`${HK}PreparationAndRecovery`]: "mindAndBody",
  [`${HK}TaiChi`]: "mindAndBody",
  [`${HK}HandCycling`]: "cycling",
  [`${HK}WheelchairWalkPace`]: "walking",
  [`${HK}WheelchairRunPace`]: "running",
  [`${HK}JumpRope`]: "mixedCardio",
};

/** Listed in the table since app 1.2.0; earlier builds sent `other`. */
const SENT_AS_OTHER_BEFORE_1_2: ReadonlySet<string> = new Set(
  [
    "Badminton",
    "CoreTraining",
    "Cooldown",
    "PreparationAndRecovery",
    "TaiChi",
    "HandCycling",
    "WheelchairWalkPace",
    "WheelchairRunPace",
    "JumpRope",
  ].map((name) => HK + name),
);

/** The sport today's app build sends for one HealthKit activity. */
export function iphoneAppSport(activityType: string): WorkoutSportType {
  return ownValue(IPHONE_APP_SPORT, activityType) ?? "other";
}

/** Every sport an app build has sent for one HealthKit activity. */
export function iphoneAppSports(activityType: string): WorkoutSportType[] {
  const sent = iphoneAppSport(activityType);
  return sent !== "other" && SENT_AS_OTHER_BEFORE_1_2.has(activityType)
    ? [sent, "other"]
    : [sent];
}

function metadataValue(metadata: unknown, key: string): unknown {
  return metadata !== null &&
    typeof metadata === "object" &&
    !Array.isArray(metadata)
    ? ownValue(metadata as Record<string, unknown>, key)
    : undefined;
}

/**
 * The metadata key of an app row that arrived as `other` and holds the sport
 * another source's copy of the session named (`settleAppSports`). The value
 * is that sport, so a sport set on the row since no longer matches it.
 */
export const GUESSED_SPORT_KEY = "guessedSport";

/** A workout as the sport rules read it. */
export interface SportRow {
  sportType: string;
  metadata?: unknown;
}

/** Whether the row's sport is one another source's copy named. */
export function isGuessedSport(row: SportRow): boolean {
  return metadataValue(row.metadata, GUESSED_SPORT_KEY) === row.sportType;
}

/** The sport the row was sent with: a guess only ever starts from `other`. */
export function sentSport(row: SportRow): string {
  return isGuessedSport(row) ? "other" : row.sportType;
}

/**
 * The activity a stored or arriving Apple Health workout says it was
 * (`metadata.activityType`, the export's identifier), or null.
 */
export function hkActivityTypeOf(metadata: unknown): string | null {
  const type = metadataValue(metadata, "activityType");
  return typeof type === "string" &&
    Object.hasOwn(HK_WORKOUT_ACTIVITY_TYPE_MAP, type)
    ? type
    : null;
}

const SESSION_SPORTS: ReadonlyMap<string, readonly string[]> = (() => {
  const together = new Map<string, Set<string>>();
  for (const type of Object.keys(HK_WORKOUT_ACTIVITY_TYPE_MAP)) {
    const sports = new Set<string>([
      resolveHkWorkoutSportType(type).sportType,
      ...iphoneAppSports(type),
    ]);
    const before = ownValue(HK_SPORT_BEFORE_PARITY, type);
    if (before) sports.add(before);
    for (const sport of sports) {
      const known = together.get(sport);
      if (known) for (const other of sports) known.add(other);
      else together.set(sport, new Set(sports));
    }
  }
  return new Map([...together].map(([k, v]) => [k, [...v].sort()]));
})();

/**
 * Every sport one Apple Health session may be filed under when `sport` is one
 * of them: today's bucket, the bucket before {@link HK_SPORT_BEFORE_PARITY}
 * changed, and what the app sends. A deletion is remembered by the session,
 * and the copy that arrives later may carry any of these.
 */
export function appleHealthSessionSports(sport: string): readonly string[] {
  return SESSION_SPORTS.get(sport) ?? [sport];
}
