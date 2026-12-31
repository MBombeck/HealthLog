/**
 * Cross-source sport-mapping parity.
 *
 * Every workout source normalises its own sport vocabulary onto the canonical
 * `WorkoutSportType` at ingest time, each through its own mapper. The
 * read-time duplicate cluster (`workoutClusterGroup` in
 * `src/lib/measurements/pick-canonical-workout-rows.ts`) is keyed on
 * `userId:sportType`, so one real session reported by two sources (Garmin
 * Connect and the Health Connect copy Garmin writes, Polar and the Apple
 * Health copy Polar Flow writes) is recognised as one workout only when both
 * mappers put it in the same bucket. A sport the two disagree on is counted
 * twice: in the workout list, the training minutes, strain and calories.
 *
 * `SPORTS` is the one table of that agreement. Each row is one real-world
 * activity, the bucket every source must land it in, and each source's own
 * label for it. Every source is named on every row; `null` says the source
 * has no label for the activity, so adding a row forces a decision per
 * source instead of leaving one to fall through to "other" unnoticed.
 */
import { describe, expect, it } from "vitest";

import { mapFitSportType } from "@/lib/fit/sport-map";
import { mapGarminSportType } from "@/lib/garmin/sport-map";
import { mapGoogleHealthSportType } from "@/lib/google-health/sport-map";
import {
  ANDROIDX_SPORT,
  PLATFORM_TO_ANDROIDX,
  mapHealthConnectSportType,
} from "@/lib/import/health-connect/exercise-types";
import {
  HK_WORKOUT_ACTIVITY_TYPE_MAP,
  resolveHkWorkoutSportType,
} from "@/lib/measurements/hk-workout-activity-type-map";
import { mapOuraSportType } from "@/lib/oura/sport-map";
import { mapPolarSportType } from "@/lib/polar/sport-map";
import { mapStravaSportType } from "@/lib/strava/sport-map";
import { mapWhoopSportType } from "@/lib/whoop/sport-map";
import {
  IPHONE_APP_SPORT,
  iphoneAppSport,
  iphoneAppSports,
} from "@/lib/workouts/iphone-app-sport";
import {
  AMBIGUOUS_APP_SPORTS,
  GUESSABLE_SPORTS,
  MOVED_SPORTS,
} from "@/lib/workouts/stored-sport";
import {
  workoutSportTypeEnum,
  type WorkoutSportType,
} from "@/lib/validations/workout";

interface SourceLabels {
  /** `HKWorkoutActivityType` identifier, as the Apple Health export writes it. */
  apple: string | null;
  /** Health Connect: [Jetpack constant (the sync), platform code (the export)]. */
  healthConnect: readonly [jetpack: number, platform: number] | null;
  garmin: string | null;
  /** FIT `session.sport` and `session.sub_sport`. */
  fit: readonly [sport: string, subSport: string | null] | null;
  /** Polar `detailed_sport_info`. */
  polar: string | null;
  strava: string | null;
  /** WHOOP `sport_name`. */
  whoop: string | null;
  oura: string | null;
  googleHealth: string | null;
}

type Source = keyof SourceLabels;

const MAPPERS: {
  [S in Source]: (label: NonNullable<SourceLabels[S]>) => string[];
} = {
  apple: (id) => [resolveHkWorkoutSportType(id).sportType],
  healthConnect: ([jetpack, platform]) => [
    mapHealthConnectSportType(jetpack, "androidx"),
    mapHealthConnectSportType(platform, "platform"),
  ],
  garmin: (key) => [mapGarminSportType(key)],
  fit: ([sport, subSport]) => [mapFitSportType(sport, subSport)],
  polar: (name) => [mapPolarSportType(name, null)],
  strava: (name) => [mapStravaSportType(name)],
  whoop: (name) => [mapWhoopSportType(undefined, name)],
  oura: (name) => [mapOuraSportType(name)],
  googleHealth: (name) => [mapGoogleHealthSportType(name)],
};

const SPORTS: Array<{
  activity: string;
  expected: WorkoutSportType;
  labels: SourceLabels;
}> = [
  {
    activity: "walking",
    expected: "walking",
    labels: {
      apple: "HKWorkoutActivityTypeWalking",
      healthConnect: [79, 53],
      garmin: "walking",
      fit: ["walking", null],
      polar: "WALKING",
      strava: "Walk",
      whoop: "Walking",
      oura: "walking",
      googleHealth: "WALKING",
    },
  },
  {
    activity: "running",
    expected: "running",
    labels: {
      apple: "HKWorkoutActivityTypeRunning",
      healthConnect: [56, 33],
      garmin: "running",
      fit: ["running", null],
      polar: "RUNNING",
      strava: "Run",
      whoop: "Running",
      oura: "running",
      googleHealth: "RUNNING",
    },
  },
  {
    activity: "cycling",
    expected: "cycling",
    labels: {
      apple: "HKWorkoutActivityTypeCycling",
      healthConnect: [8, 4],
      garmin: "road_biking",
      fit: ["cycling", null],
      polar: "CYCLING",
      strava: "Ride",
      whoop: "Cycling",
      oura: "cycling",
      googleHealth: "BIKING",
    },
  },
  {
    activity: "hiking",
    expected: "hiking",
    labels: {
      apple: "HKWorkoutActivityTypeHiking",
      healthConnect: [37, 21],
      garmin: "hiking",
      fit: ["hiking", null],
      polar: "HIKING",
      strava: "Hike",
      whoop: "Hiking/Rucking",
      oura: "hiking",
      googleHealth: "HIKING",
    },
  },
  {
    activity: "snowshoeing",
    expected: "hiking",
    labels: {
      apple: null,
      healthConnect: [63, 40],
      garmin: "snow_shoe_ws",
      fit: ["snowshoeing", null],
      polar: "SNOWSHOE_TREKKING",
      strava: "Snowshoe",
      whoop: null,
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "swimming",
    expected: "swimming",
    labels: {
      apple: "HKWorkoutActivityTypeSwimming",
      healthConnect: [74, 49],
      garmin: "lap_swimming",
      fit: ["swimming", null],
      polar: "POOL_SWIMMING",
      strava: "Swim",
      whoop: "Swimming",
      oura: "swimming",
      googleHealth: "SWIMMING",
    },
  },
  {
    activity: "water polo",
    expected: "swimming",
    labels: {
      apple: "HKWorkoutActivityTypeWaterPolo",
      healthConnect: [80, 54],
      garmin: null,
      fit: null,
      polar: null,
      strava: null,
      whoop: "Water Polo",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "rowing",
    expected: "rowing",
    labels: {
      apple: "HKWorkoutActivityTypeRowing",
      healthConnect: [53, 31],
      garmin: "rowing",
      fit: ["rowing", null],
      polar: "ROWING",
      strava: "Rowing",
      whoop: "Rowing",
      oura: "rowing",
      googleHealth: "ROWING",
    },
  },
  {
    activity: "paddling",
    expected: "rowing",
    labels: {
      apple: "HKWorkoutActivityTypePaddleSports",
      healthConnect: [46, 25],
      garmin: "paddling",
      fit: ["paddling", null],
      polar: "PADDLING",
      strava: "Kayaking",
      whoop: "Kayaking",
      oura: "paddling",
      googleHealth: null,
    },
  },
  {
    activity: "elliptical",
    expected: "elliptical",
    labels: {
      apple: "HKWorkoutActivityTypeElliptical",
      healthConnect: [25, 60],
      garmin: "elliptical",
      fit: ["fitness_equipment", "elliptical"],
      polar: "ELLIPTICAL",
      strava: "Elliptical",
      whoop: "Elliptical",
      oura: "elliptical",
      googleHealth: "ELLIPTICAL",
    },
  },
  {
    activity: "stair climbing",
    expected: "stairClimber",
    labels: {
      apple: "HKWorkoutActivityTypeStairClimbing",
      healthConnect: [68, 44],
      garmin: "stair_climbing",
      fit: ["fitness_equipment", "stair_climbing"],
      polar: "STAIR_CLIMBING",
      strava: "StairStepper",
      whoop: "Stairmaster",
      oura: "stair_climbing",
      googleHealth: "STAIR_CLIMBING",
    },
  },
  {
    activity: "strength training",
    expected: "strength",
    labels: {
      apple: "HKWorkoutActivityTypeTraditionalStrengthTraining",
      healthConnect: [70, 45],
      garmin: "strength_training",
      fit: ["training", "strength_training"],
      polar: "STRENGTH_TRAINING",
      strava: "WeightTraining",
      whoop: "Weightlifting",
      oura: "strength_training",
      googleHealth: "STRENGTH_TRAINING",
    },
  },
  {
    activity: "interval training",
    expected: "hiit",
    labels: {
      apple: "HKWorkoutActivityTypeHighIntensityIntervalTraining",
      healthConnect: [36, 20],
      garmin: "hiit",
      fit: ["hiit", null],
      polar: "HIIT",
      strava: "HighIntensityIntervalTraining",
      whoop: "HIIT",
      oura: "hiit",
      googleHealth: "HIIT",
    },
  },
  {
    activity: "yoga",
    expected: "yoga",
    labels: {
      apple: "HKWorkoutActivityTypeYoga",
      healthConnect: [83, 57],
      garmin: "yoga",
      fit: ["training", "yoga"],
      polar: "YOGA",
      strava: "Yoga",
      whoop: "Yoga",
      oura: "yoga",
      googleHealth: "YOGA",
    },
  },
  {
    activity: "pilates",
    expected: "mindAndBody",
    labels: {
      apple: "HKWorkoutActivityTypePilates",
      healthConnect: [48, 27],
      garmin: "pilates",
      fit: ["training", "pilates"],
      polar: "PILATES",
      strava: "Pilates",
      whoop: "Pilates",
      oura: "pilates",
      googleHealth: "PILATES",
    },
  },
  {
    activity: "dance",
    expected: "dance",
    labels: {
      apple: "HKWorkoutActivityTypeDance",
      healthConnect: [16, 10],
      garmin: "dance",
      fit: ["dance", null],
      polar: "DANCE",
      strava: "Dance",
      whoop: "Dance",
      oura: "dance",
      googleHealth: "DANCE",
    },
  },
  {
    activity: "climbing",
    expected: "climbing",
    labels: {
      apple: "HKWorkoutActivityTypeClimbing",
      healthConnect: [51, 29],
      garmin: "rock_climbing",
      fit: ["rock_climbing", null],
      polar: "ROCK_CLIMBING",
      strava: "RockClimbing",
      whoop: "Rock Climbing",
      oura: "rock_climbing",
      googleHealth: "ROCK_CLIMBING",
    },
  },
  {
    activity: "gymnastics",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeGymnastics",
      healthConnect: [34, 18],
      garmin: null,
      fit: null,
      polar: null,
      strava: null,
      whoop: "Gymnastics",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "golf",
    expected: "golf",
    labels: {
      apple: "HKWorkoutActivityTypeGolf",
      healthConnect: [32, 16],
      garmin: "golf",
      fit: ["golf", null],
      polar: "GOLF",
      strava: "Golf",
      whoop: "Golf",
      oura: "golf",
      googleHealth: "GOLF",
    },
  },
  {
    activity: "tennis",
    expected: "tennis",
    labels: {
      apple: "HKWorkoutActivityTypeTennis",
      healthConnect: [76, 51],
      garmin: "tennis",
      fit: ["tennis", null],
      polar: "TENNIS",
      strava: "Tennis",
      whoop: "Tennis",
      oura: "tennis",
      googleHealth: "TENNIS",
    },
  },
  {
    activity: "squash",
    expected: "tennis",
    labels: {
      apple: "HKWorkoutActivityTypeSquash",
      healthConnect: [66, 43],
      garmin: "squash",
      fit: ["racket", "squash"],
      polar: "SQUASH",
      strava: "Squash",
      whoop: "Squash",
      oura: "squash",
      googleHealth: null,
    },
  },
  {
    activity: "racquetball",
    expected: "tennis",
    labels: {
      apple: "HKWorkoutActivityTypeRacquetball",
      healthConnect: [50, 28],
      garmin: "racquetball",
      fit: ["racket", "racquetball"],
      polar: "RACQUETBALL",
      strava: "Racquetball",
      whoop: null,
      oura: "racquetball",
      googleHealth: null,
    },
  },
  {
    activity: "table tennis",
    expected: "tennis",
    labels: {
      apple: "HKWorkoutActivityTypeTableTennis",
      healthConnect: [75, 50],
      garmin: "table_tennis",
      fit: ["racket", "table_tennis"],
      polar: "TABLE_TENNIS",
      strava: "TableTennis",
      whoop: "Table Tennis",
      oura: "table_tennis",
      googleHealth: null,
    },
  },
  {
    activity: "pickleball",
    expected: "tennis",
    labels: {
      apple: "HKWorkoutActivityTypePickleball",
      healthConnect: null,
      garmin: "pickleball",
      fit: ["racket", "pickleball"],
      polar: "PICKLEBALL",
      strava: "Pickleball",
      whoop: "Pickleball",
      oura: "pickleball",
      googleHealth: null,
    },
  },
  {
    activity: "badminton",
    expected: "badminton",
    labels: {
      apple: "HKWorkoutActivityTypeBadminton",
      healthConnect: [2, 1],
      garmin: "badminton",
      fit: ["racket", "badminton"],
      polar: "BADMINTON",
      strava: "Badminton",
      whoop: "Badminton",
      oura: "badminton",
      googleHealth: "BADMINTON",
    },
  },
  {
    activity: "basketball",
    expected: "basketball",
    labels: {
      apple: "HKWorkoutActivityTypeBasketball",
      healthConnect: [5, 3],
      garmin: "basketball",
      fit: ["basketball", null],
      polar: "BASKETBALL",
      strava: "Basketball",
      whoop: "Basketball",
      oura: "basketball",
      googleHealth: "BASKETBALL",
    },
  },
  {
    activity: "soccer",
    expected: "soccer",
    labels: {
      apple: "HKWorkoutActivityTypeSoccer",
      healthConnect: [64, 41],
      garmin: "soccer",
      fit: ["soccer", null],
      polar: "SOCCER",
      strava: "Soccer",
      whoop: "Soccer",
      oura: "soccer",
      googleHealth: "SOCCER",
    },
  },
  {
    activity: "american football",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeAmericanFootball",
      healthConnect: [28, 13],
      garmin: null,
      fit: ["american_football", null],
      polar: null,
      strava: null,
      whoop: null,
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "australian football",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeAustralianFootball",
      healthConnect: [29, 14],
      garmin: null,
      fit: null,
      polar: null,
      strava: null,
      whoop: "Australian Football",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "rugby",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeRugby",
      healthConnect: [55, 32],
      garmin: null,
      fit: ["rugby", null],
      polar: null,
      strava: null,
      whoop: "Rugby",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "volleyball",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeVolleyball",
      healthConnect: [78, 52],
      garmin: null,
      fit: ["volleyball", null],
      polar: "VOLLEYBALL",
      strava: "Volleyball",
      whoop: "Volleyball",
      oura: "volleyball",
      googleHealth: null,
    },
  },
  {
    activity: "handball",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeHandball",
      healthConnect: [35, 19],
      garmin: null,
      fit: null,
      polar: "HANDBALL",
      strava: null,
      whoop: "Handball",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "baseball",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeBaseball",
      healthConnect: [4, 2],
      garmin: null,
      fit: ["baseball", null],
      polar: null,
      strava: null,
      whoop: "Baseball",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "softball",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeSoftball",
      healthConnect: [65, 42],
      garmin: null,
      fit: null,
      polar: null,
      strava: null,
      whoop: "Softball",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "cricket",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeCricket",
      healthConnect: [14, 9],
      garmin: null,
      fit: ["cricket", null],
      polar: null,
      strava: "Cricket",
      whoop: "Cricket",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "hockey",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeHockey",
      healthConnect: [38, 22],
      garmin: null,
      fit: ["hockey", null],
      polar: "ICE_HOCKEY",
      strava: null,
      whoop: "Ice Hockey",
      oura: "hockey",
      googleHealth: null,
    },
  },
  {
    activity: "lacrosse",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeLacrosse",
      healthConnect: null,
      garmin: null,
      fit: ["lacrosse", null],
      polar: null,
      strava: null,
      whoop: "Lacrosse",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "boxing",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeBoxing",
      healthConnect: [11, 7],
      garmin: "boxing",
      fit: ["boxing", null],
      polar: "BOXING",
      strava: null,
      whoop: "Boxing",
      oura: "boxing",
      googleHealth: null,
    },
  },
  {
    activity: "kickboxing",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeKickboxing",
      healthConnect: null,
      garmin: null,
      fit: null,
      polar: "KICKBOXING",
      strava: null,
      whoop: "Kickboxing",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "martial arts",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeMartialArts",
      healthConnect: [44, 24],
      garmin: null,
      fit: null,
      polar: "MARTIAL_ARTS",
      strava: null,
      whoop: "Martial Arts",
      oura: "martial_arts",
      googleHealth: null,
    },
  },
  {
    activity: "fencing",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeFencing",
      healthConnect: [27, 12],
      garmin: null,
      fit: null,
      polar: null,
      strava: null,
      whoop: "Fencing",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "downhill skiing",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeDownhillSkiing",
      healthConnect: [61, 38],
      garmin: "resort_skiing",
      fit: ["alpine_skiing", null],
      polar: "ALPINE_SKIING",
      strava: "AlpineSki",
      whoop: "Skiing",
      oura: "downhill_skiing",
      googleHealth: null,
    },
  },
  {
    activity: "snowboarding",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeSnowboarding",
      healthConnect: [62, 39],
      garmin: "resort_snowboarding",
      fit: ["snowboarding", null],
      polar: "SNOWBOARDING",
      strava: "Snowboard",
      whoop: "Snowboarding",
      oura: "snowboarding",
      googleHealth: null,
    },
  },
  {
    activity: "ice skating",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeSkatingSports",
      healthConnect: [39, 23],
      garmin: null,
      fit: ["ice_skating", null],
      polar: "ICE_SKATING",
      strava: "IceSkate",
      whoop: "Ice Skating",
      oura: "ice_skating",
      googleHealth: null,
    },
  },
  {
    activity: "surfing",
    expected: "surfing",
    labels: {
      apple: "HKWorkoutActivityTypeSurfingSports",
      healthConnect: [72, 47],
      garmin: "surfing",
      fit: ["surfing", null],
      polar: "SURFING",
      strava: "Surfing",
      whoop: "Surfing",
      oura: "surfing",
      googleHealth: "SURFING",
    },
  },
  {
    // Apple's surf type covers both boards, so every source files them there.
    activity: "windsurfing",
    expected: "surfing",
    labels: {
      apple: "HKWorkoutActivityTypeSurfingSports",
      healthConnect: null,
      garmin: "windsurfing_v2",
      fit: ["windsurfing", null],
      polar: "WINDSURFING",
      strava: "Windsurf",
      whoop: null,
      oura: null,
      googleHealth: "WINDSURFING",
    },
  },
  {
    activity: "kitesurfing",
    expected: "surfing",
    labels: {
      apple: "HKWorkoutActivityTypeSurfingSports",
      healthConnect: null,
      garmin: "kiteboarding_v2",
      fit: ["kitesurfing", null],
      polar: "KITESURFING",
      strava: "Kitesurf",
      whoop: "Kite Boarding",
      oura: null,
      googleHealth: "KITESURFING",
    },
  },
  {
    activity: "sailing",
    expected: "other",
    labels: {
      apple: "HKWorkoutActivityTypeSailing",
      healthConnect: [58, 35],
      garmin: null,
      fit: ["sailing", null],
      polar: "SAILING",
      strava: "Sail",
      whoop: "Sailing",
      oura: null,
      googleHealth: null,
    },
  },
  {
    activity: "wheelchair",
    expected: "other",
    labels: {
      // Apple splits wheelchair workouts by pace (walking / running).
      apple: null,
      healthConnect: [82, 56],
      garmin: null,
      fit: null,
      polar: null,
      strava: "Wheelchair",
      whoop: "Wheelchair Pushing",
      oura: null,
      googleHealth: null,
    },
  },
];

describe("sport-map parity: every source lands one activity in one bucket", () => {
  it.each(SPORTS)("$activity -> $expected", ({ expected, labels }) => {
    for (const source of Object.keys(MAPPERS) as Source[]) {
      const label = labels[source];
      if (label === null) continue;
      const map = MAPPERS[source] as (l: NonNullable<typeof label>) => string[];
      for (const got of map(label)) {
        expect(got, `${source} ${JSON.stringify(label)}`).toBe(expected);
      }
    }
  });

  it("every Apple identifier in the table is one the Apple map knows", () => {
    for (const { labels } of SPORTS) {
      if (labels.apple === null) continue;
      expect(resolveHkWorkoutSportType(labels.apple).known, labels.apple).toBe(
        true,
      );
    }
  });
});

describe("sport-map parity: the iPhone app's own table", () => {
  /**
   * The activities a released app build files elsewhere than the server, with
   * what it sends. Such a row carries no HealthKit type, so it is matched to
   * its twins by `stored-sport.ts` and `export-healthkit-twins.ts`, which read
   * this disagreement from the same two tables. A new line here means more
   * workouts depend on that matching; it is a decision, not a fix for a red
   * test.
   */
  const FILED_ELSEWHERE: Record<string, string> = {
    Climbing: "other",
    Dance: "other",
    DanceInspiredTraining: "other",
    JumpRope: "mixedCardio",
    MixedMetabolicCardioTraining: "other",
    PaddleSports: "other",
    Pickleball: "other",
    Racquetball: "other",
    Squash: "other",
    SurfingSports: "other",
    SwimBikeRun: "swimming",
    TableTennis: "other",
    WaterPolo: "other",
    WaterSports: "other",
  };

  it("agrees with the server on every activity but the ones on record", () => {
    const differs: Record<string, string> = {};
    for (const type of Object.keys(HK_WORKOUT_ACTIVITY_TYPE_MAP)) {
      const sent = iphoneAppSport(type);
      if (sent !== resolveHkWorkoutSportType(type).sportType) {
        differs[type.replace("HKWorkoutActivityType", "")] = sent;
      }
    }
    expect(differs).toEqual(FILED_ELSEWHERE);
  });

  it("takes another source's word only for what the app sent as `other`", () => {
    // A swim or a mixed cardio session is what the app calls it: cross
    // training (a triathlon) and HIIT (rope jumping) reach it by type alone.
    const fromOther = Object.entries(FILED_ELSEWHERE)
      .filter(([, sent]) => sent === "other")
      .map(
        ([type]) =>
          resolveHkWorkoutSportType(`HKWorkoutActivityType${type}`).sportType,
      );
    expect([...GUESSABLE_SPORTS].sort()).toEqual(
      [...new Set(fromOther)].sort(),
    );
    expect(GUESSABLE_SPORTS).not.toContain("hiit");
    expect(GUESSABLE_SPORTS).not.toContain("other");
  });

  it("names only activities the server's table knows", () => {
    for (const type of Object.keys(IPHONE_APP_SPORT)) {
      expect(resolveHkWorkoutSportType(type).known, type).toBe(true);
    }
  });

  it.each(SPORTS)(
    "$activity: a build's own sport is the bucket, or one the twin match covers",
    ({ expected, labels }) => {
      if (labels.apple === null) return;
      for (const sent of iphoneAppSports(labels.apple)) {
        if (sent === expected) continue;
        expect(AMBIGUOUS_APP_SPORTS, labels.apple).toContain(sent);
      }
    },
  );
});

describe("sport-map parity: stored rows follow a moved bucket", () => {
  it("every move ends in another bucket than it starts from", () => {
    // Equal ends would leave the row a candidate of every run.
    for (const move of MOVED_SPORTS) {
      expect(move.to, `${move.source} ${move.label}`).not.toBe(move.from);
    }
  });

  it("climbing and surfing move to their own sport from every source", () => {
    const moved = (to: string) =>
      [
        ...new Set(
          MOVED_SPORTS.filter((m) => m.to === to).map((m) => m.source),
        ),
      ].sort();
    const sources = [
      "APPLE_HEALTH",
      "GARMIN",
      "GOOGLE_HEALTH",
      "HEALTH_CONNECT",
      "IMPORT",
      "OURA",
      "POLAR",
      "STRAVA",
      "WHOOP",
    ];
    expect(moved("climbing")).toEqual(sources);
    expect(moved("surfing")).toEqual(sources);
  });
});

describe("sport-map parity: Health Connect decides every exercise type explicitly", () => {
  it("every Jetpack constant has its own row in the sport table", () => {
    // The platform numbering's Jetpack twins plus OTHER_WORKOUT are the
    // whole Jetpack set; a constant missing from the table would fall to
    // "other" without anyone having decided it.
    const jetpack = new Set([0, ...Object.values(PLATFORM_TO_ANDROIDX)]);
    expect(jetpack.size).toBeGreaterThan(60);
    for (const code of jetpack) {
      expect(Object.hasOwn(ANDROIDX_SPORT, code), `Jetpack ${code}`).toBe(true);
    }
  });
});

describe("sport-map parity: every mapper only emits canonical values", () => {
  const valid = new Set<string>(workoutSportTypeEnum.options);
  const stringMappers: Record<string, (raw: string) => string> = {
    apple: (raw) => resolveHkWorkoutSportType(raw).sportType,
    garmin: (raw) => mapGarminSportType(raw),
    fit: (raw) => mapFitSportType(raw, raw),
    polar: (raw) => mapPolarSportType(raw, raw),
    strava: (raw) => mapStravaSportType(raw),
    whoop: (raw) => mapWhoopSportType(undefined, raw),
    oura: (raw) => mapOuraSportType(raw),
    googleHealth: (raw) => mapGoogleHealthSportType(raw),
  };

  it.each(Object.entries(stringMappers))(
    "%s: garbage input resolves to 'other', never throws, never echoes the raw string",
    (_name, mapper) => {
      for (const garbage of ["", "   ", "not-a-real-sport", "🚴", "NaN"]) {
        expect(() => mapper(garbage)).not.toThrow();
        expect(mapper(garbage)).toBe("other");
      }
    },
  );

  it("Health Connect: unreadable or unknown codes resolve to 'other'", () => {
    for (const scheme of ["androidx", "platform"] as const) {
      for (const code of [-1, 999, 1.5, "56", null, undefined]) {
        expect(mapHealthConnectSportType(code, scheme)).toBe("other");
      }
    }
  });

  it("every value in the Health Connect sport table is canonical", () => {
    for (const sport of Object.values(ANDROIDX_SPORT)) {
      expect(valid.has(sport), sport).toBe(true);
    }
  });

  it("a Strava workout NEVER lands on the raw PascalCase label (the brick-collapse root cause)", () => {
    for (const raw of ["Run", "Ride", "VirtualRide", "TrailRun", "Workout"]) {
      const result = mapStravaSportType(raw);
      expect(result).not.toBe(raw);
      expect(valid.has(result)).toBe(true);
    }
  });
});
