import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { workoutSportTypeEnum } from "@/lib/validations/workout";

import {
  activityWindowKeys,
  combineActivity,
  computeActivityPillar,
  EXERCISE_LIFT_CAP,
} from "../activity";
import { readActivityDays } from "../activity-read";
import { activityUnionRows } from "./fixtures/activity-union";
import {
  exerciseWeek,
  SPORT_INTENSITY,
  unitedWorkoutMinutes,
  workoutIntensity,
} from "../exercise-minutes";
import type {
  ActivityExerciseInput,
  ActivityPillarInput,
  ExerciseWorkout,
  PillarValue,
} from "../types";

const NOW = new Date("2026-08-01T12:00:00.000Z");
const TZ = "Europe/Berlin";
const WINDOW = activityWindowKeys(NOW, TZ);
const MIN = 60_000;

/** The 28 window days, oldest first. */
const WINDOW_DAYS = Array.from({ length: 28 }, (_, i) => {
  const d = new Date(`${WINDOW.startDay}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

function stepsInput(
  stepsPerDay: number,
  ageYears: number | null = 40,
): ActivityPillarInput {
  return {
    source: "live",
    readFailed: false,
    asOf: NOW,
    timezone: TZ,
    ageYears,
    days: WINDOW_DAYS.map((day) => ({ day, value: stepsPerDay })),
    sources: ["APPLE_HEALTH"],
  };
}

/** A local 10:00 (Berlin summer time) start on `day`, lasting `minutes`. */
function workout(
  day: string,
  sportType: string,
  minutes: number,
  extra: Partial<ExerciseWorkout> = {},
): ExerciseWorkout {
  return {
    sportType,
    startedAt: new Date(`${day}T08:00:00.000Z`),
    durationSec: minutes * 60,
    pauseDurationSec: null,
    avgHeartRate: null,
    ...extra,
  };
}

/** Workouts on the given weekdays (0 = the window's first day) of every week. */
function weekly(
  weekdays: number[],
  make: (day: string) => ExerciseWorkout,
): ExerciseWorkout[] {
  return WINDOW_DAYS.filter((_, i) => weekdays.includes(i % 7)).map(make);
}

function exercise(
  parts: Partial<ActivityExerciseInput>,
): ActivityExerciseInput {
  return {
    devices: [],
    workouts: [],
    earliestDay: "2026-05-01",
    sources: ["APPLE_HEALTH"],
    ...parts,
  };
}

/** Apple exercise minutes, the same every day, adding up to `perWeek`. */
function appleMinutes(perWeek: number) {
  return WINDOW_DAYS.map((day) => ({
    day,
    moderate: perWeek / 7,
    vigorous: 0,
  }));
}

function value(input: ActivityPillarInput): PillarValue {
  const result = computeActivityPillar(input);
  if (result.status !== "ok") throw new Error(`not ok: ${result.status}`);
  return result.value;
}

/**
 * The synthetic profiles of the design (`activity-score-design.md` §6), under
 * 60 unless stated. `today` is the steps-only score the pillar gave before
 * the exercise part existed.
 */
const PROFILES = [
  {
    name: "walker with a watch",
    steps: 9_000,
    exercise: exercise({ devices: appleMinutes(140) }),
    today: 90,
    expected: 90,
    decidedBy: "steps",
    parts: { aerobic: 93, strength: 0, exercise: 70 },
  },
  {
    name: "gym-goer, manual workouts",
    steps: 6_000,
    exercise: exercise({
      workouts: [
        ...weekly([0, 2, 4], (day) => workout(day, "strength", 60)),
        ...weekly([5], (day) => workout(day, "hiit", 30)),
      ],
    }),
    today: 60,
    expected: 100,
    decidedBy: "exercise",
    parts: { aerobic: 100, strength: 100, exercise: 100 },
  },
  {
    name: "swimmer without a pulse",
    steps: 4_000,
    exercise: exercise({
      workouts: weekly([0, 2, 4], (day) => workout(day, "swimming", 45)),
    }),
    today: 40,
    expected: 68,
    decidedBy: "exercise",
    parts: { aerobic: 90, strength: 0, exercise: 68 },
  },
  {
    name: "sedentary",
    steps: 3_000,
    exercise: exercise({ devices: appleMinutes(35) }),
    today: 30,
    expected: 30,
    decidedBy: "steps",
    parts: { aerobic: 23, strength: 0, exercise: 18 },
  },
  {
    name: "runner with a desk job",
    steps: 5_500,
    exercise: exercise({
      workouts: weekly([0, 2, 4], (day) => workout(day, "running", 40)),
    }),
    today: 55,
    expected: 75,
    decidedBy: "exercise",
    parts: { aerobic: 100, strength: 0, exercise: 75 },
  },
  {
    name: "cyclist, 65",
    steps: 4_000,
    ageYears: 65,
    exercise: exercise({
      workouts: [
        ...weekly([0, 2, 4], (day) => workout(day, "cycling", 50)),
        ...weekly([6], (day) => workout(day, "strength", 30)),
      ],
    }),
    today: 50,
    expected: 88,
    decidedBy: "exercise",
    parts: { aerobic: 100, strength: 50, exercise: 88 },
  },
  {
    name: "weekend athlete, pulse vigorous",
    steps: 2_000,
    exercise: exercise({
      workouts: weekly([5, 6], (day) =>
        workout(day, "cycling", 90, { avgHeartRate: 150 }),
      ),
    }),
    today: 20,
    expected: 70,
    decidedBy: "exercise",
    capped: true,
    parts: { aerobic: 100, strength: 0, exercise: 75 },
  },
] as const;

describe("the activity pillar's synthetic profiles", () => {
  it.each(PROFILES)("$name", (profile) => {
    const age = "ageYears" in profile ? profile.ageYears : 40;
    const today = value(stepsInput(profile.steps, age));
    const next = value({
      ...stepsInput(profile.steps, age),
      exercise: profile.exercise,
    });

    expect(today.score).toBe(profile.today);
    expect(next.score).toBe(profile.expected);
    expect(next.activityParts?.decidedBy).toBe(profile.decidedBy);
    expect(next.activityParts?.capped).toBe(
      "capped" in profile ? profile.capped : false,
    );
    expect(next.activityParts?.exercise).toMatchObject({
      aerobicScore: profile.parts.aerobic,
      strengthScore: profile.parts.strength,
      score: profile.parts.exercise,
    });
    expect(next.activityParts?.steps?.score).toBe(profile.today);
    expect(next.deltaIdentity).toBe("ACTIVITY_STEPS_EXERCISE");
  });

  it("scores no profile lower than the steps-only rule did", () => {
    for (const profile of PROFILES) {
      const age = "ageYears" in profile ? profile.ageYears : 40;
      const before = value(stepsInput(profile.steps, age)).score;
      const after = value({
        ...stepsInput(profile.steps, age),
        exercise: profile.exercise,
      }).score;
      expect(after, profile.name).toBeGreaterThanOrEqual(before);
    }
  });

  it("takes observed and reference from the deciding part", () => {
    const swimmer = value({
      ...stepsInput(4_000),
      exercise: PROFILES[2].exercise,
    });
    expect(swimmer.observed).toMatchObject({ value: 135, unit: "min/week" });
    expect(swimmer.reference).toMatchObject({
      kind: "guideline-band",
      low: 150,
      high: 300,
      source: "WHO 2020",
    });

    const walker = value({
      ...stepsInput(9_000),
      exercise: PROFILES[0].exercise,
    });
    expect(walker.observed).toMatchObject({ value: 9_000, unit: "steps/day" });
    expect(walker.reference.source).toBe("Paluch 2022");
  });
});

describe("combining the two parts", () => {
  it("never falls below the steps part, for every pair of parts", () => {
    for (let steps = 0; steps <= 100; steps += 1) {
      for (let ex = 0; ex <= 100; ex += 2.5) {
        const combined = combineActivity(steps, ex)!;
        expect(combined.score).toBeGreaterThanOrEqual(steps);
        expect(combined.score).toBeLessThanOrEqual(
          Math.max(steps, Math.min(100, steps + EXERCISE_LIFT_CAP)),
        );
      }
      expect(combineActivity(steps, null)!.score).toBe(steps);
    }
  });

  it("holds the exercise part to 50 points above the steps part", () => {
    expect(combineActivity(20, 75)).toEqual({
      score: 70,
      decidedBy: "exercise",
      capped: true,
    });
    expect(combineActivity(30, 75)).toEqual({
      score: 75,
      decidedBy: "exercise",
      capped: false,
    });
  });

  it("scores from whichever single part is readable, with no cap", () => {
    expect(combineActivity(null, 90)).toEqual({
      score: 90,
      decidedBy: "exercise",
      capped: false,
    });
    expect(combineActivity(null, null)).toBeNull();
  });
});

describe("which parts are readable", () => {
  it("scores exactly as before without a training source", () => {
    const before = value(stepsInput(7_500));
    const after = value({ ...stepsInput(7_500), exercise: null });
    expect(after.score).toBe(before.score);
    expect(after.observed).toEqual(before.observed);
    expect(after.reference).toEqual(before.reference);
    expect(after.noiseFloor).toBe(before.noiseFloor);
    expect(after.deltaIdentity).toBe("ACTIVITY_STEPS");
    expect(after.activityParts).toMatchObject({
      decidedBy: "steps",
      exercise: null,
    });
  });

  it("scores the exercise part alone when steps are too sparse", () => {
    const input: ActivityPillarInput = {
      ...stepsInput(8_000),
      days: [],
      exercise: PROFILES[2].exercise,
    };
    const result = value(input);
    expect(result.score).toBe(68);
    expect(result.deltaIdentity).toBe("ACTIVITY_EXERCISE");
    expect(result.activityParts?.steps).toBeNull();
  });

  it("leaves the exercise part out when its record starts after the window's eighth day", () => {
    const late = value({
      ...stepsInput(4_000),
      exercise: { ...PROFILES[2].exercise, earliestDay: WINDOW_DAYS[8]! },
    });
    expect(late.score).toBe(40);
    expect(late.activityParts?.exercise).toBeNull();

    const onTime = value({
      ...stepsInput(4_000),
      exercise: { ...PROFILES[2].exercise, earliestDay: WINDOW_DAYS[7]! },
    });
    expect(onTime.activityParts?.exercise).not.toBeNull();
  });

  it("averages the exercise over the weeks the record covers", () => {
    // A record starting on the window's eighth day holds three weeks: 150
    // minutes in each of them is 150 a week, not 150 spread over four.
    const start = WINDOW_DAYS[7]!;
    const week = exerciseWeek({
      ...WINDOW,
      timezone: TZ,
      ageYears: 40,
      devices: appleMinutes(150).filter((d) => d.day >= start),
      workouts: [],
      earliestDay: start,
    });
    expect(week.moderateMinPerWeek).toBeCloseTo(150, 6);
    expect(week.weeklyEquivalents).toHaveLength(3);
  });

  it("stays insufficient with neither part", () => {
    const result = computeActivityPillar({ ...stepsInput(8_000), days: [] });
    expect(result.status).toBe("insufficient");
  });
});

describe("nothing counts twice", () => {
  const day = WINDOW_DAYS[10]!;
  const week = (
    args: Parameters<typeof exerciseWeek>[0]["workouts"],
    devices = [] as Parameters<typeof exerciseWeek>[0]["devices"],
  ) =>
    exerciseWeek({
      ...WINDOW,
      timezone: TZ,
      ageYears: 40,
      devices,
      workouts: args,
    });

  it("takes a watch run and the same day's Apple minutes once, the larger", () => {
    const run = workout(day, "running", 40);
    // 40 vigorous minutes are 80 moderate-equivalent; the day's 45 Apple
    // minutes already hold the run.
    const both = week([run], [{ day, moderate: 45, vigorous: 0 }]);
    expect(both.weeklyEquivalents.reduce((a, b) => a + b, 0)).toBe(80);

    const busier = week([run], [{ day, moderate: 100, vigorous: 0 }]);
    expect(busier.weeklyEquivalents.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("counts overlapping sessions once, at the higher intensity", () => {
    const start = Date.parse(`${day}T08:00:00.000Z`);
    expect(
      unitedWorkoutMinutes([
        { start, end: start + 40 * MIN, intensity: 2 },
        { start: start + 20 * MIN, end: start + 60 * MIN, intensity: 1 },
      ]),
    ).toEqual({ moderate: 20, vigorous: 40 });
  });

  it("counts a session past midnight on the day it started", () => {
    const late = {
      ...workout(day, "cycling", 60),
      startedAt: new Date(`${day}T21:30:00.000Z`), // 23:30 in Berlin
    };
    const result = week([late]);
    const weekIndex = Math.floor(WINDOW_DAYS.indexOf(day) / 7);
    expect(result.weeklyEquivalents[weekIndex]).toBe(60);
  });

  it("counts active time only, without pauses", () => {
    const paused = workout(day, "cycling", 60, { pauseDurationSec: 15 * 60 });
    expect(week([paused]).moderateMinPerWeek).toBe(45 / 4);
  });

  it("makes one strength day of two strength sessions on one day", () => {
    const result = week([
      workout(day, "strength", 30),
      {
        ...workout(day, "strength", 30),
        startedAt: new Date(`${day}T16:00:00.000Z`),
      },
    ]);
    expect(result.strengthDaysPerWeek).toBe(1 / 4);
  });
});

describe("intensity classes", () => {
  it("covers every sport type", () => {
    for (const sport of workoutSportTypeEnum.options) {
      expect(SPORT_INTENSITY, sport).toHaveProperty(sport);
    }
  });

  it("lifts cycling to vigorous by pulse", () => {
    expect(
      workoutIntensity({ sportType: "cycling", avgHeartRate: null }, 40),
    ).toBe(1);
    // Tanaka at 40: 180 bpm; 150 is 83 %.
    expect(
      workoutIntensity({ sportType: "cycling", avgHeartRate: 150 }, 40),
    ).toBe(2);
  });

  it("never lowers strength by a low average pulse", () => {
    expect(
      workoutIntensity({ sportType: "strength", avgHeartRate: 80 }, 40),
    ).toBe(1);
  });

  it("counts yoga as light", () => {
    expect(
      workoutIntensity({ sportType: "yoga", avgHeartRate: null }, 40),
    ).toBe(0);
    const result = exerciseWeek({
      ...WINDOW,
      timezone: TZ,
      ageYears: 40,
      devices: [],
      workouts: [workout(WINDOW_DAYS[3]!, "yoga", 60)],
    });
    expect(result.moderateMinPerWeek + result.vigorousMinPerWeek).toBe(0);
  });
});

describe("the activity read", () => {
  function minuteRow(
    type: string,
    source: string,
    value: number,
    measuredAt = "2026-07-20T12:00:00.000Z",
  ) {
    return {
      type,
      value,
      unit: "min",
      source,
      measuredAt: new Date(measuredAt),
      deviceType: null,
    };
  }

  function db(
    rows: Parameters<typeof activityUnionRows>[0],
    workouts: Parameters<typeof activityUnionRows>[1] = [],
  ) {
    return {
      $queryRaw: vi.fn().mockResolvedValue(activityUnionRows(rows, workouts)),
      workout: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;
  }

  it("takes one source's minutes a day, by the steps ladder", async () => {
    const result = await readActivityDays({
      db: db([
        minuteRow("EXERCISE_MINUTES", "APPLE_HEALTH", 30),
        minuteRow("MODERATE_ACTIVITY_MINUTES", "GARMIN", 50),
        minuteRow("VIGOROUS_ACTIVITY_MINUTES", "GARMIN", 20),
      ]),
      userId: "user-1",
      priority: null,
      timezone: TZ,
      asOf: NOW,
    });
    expect(result.exercise?.devices).toEqual([
      { day: "2026-07-20", moderate: 30, vigorous: 0 },
    ]);

    const garminFirst = await readActivityDays({
      db: db([
        minuteRow("EXERCISE_MINUTES", "APPLE_HEALTH", 30),
        minuteRow("MODERATE_ACTIVITY_MINUTES", "GARMIN", 50),
        minuteRow("VIGOROUS_ACTIVITY_MINUTES", "GARMIN", 20),
      ]),
      userId: "user-1",
      priority: { steps: ["GARMIN", "APPLE_HEALTH"] },
      timezone: TZ,
      asOf: NOW,
    });
    expect(garminFirst.exercise?.devices).toEqual([
      { day: "2026-07-20", moderate: 50, vigorous: 20 },
    ]);
  });

  it("has no exercise input without a training source", async () => {
    const result = await readActivityDays({
      db: db([]),
      userId: "user-1",
      priority: null,
      timezone: TZ,
      asOf: NOW,
    });
    expect(result.exercise).toBeNull();
  });

  it("leaves workouts out while the workouts module is off", async () => {
    const result = await readActivityDays({
      db: db(
        [],
        [
          {
            id: "a",
            source: "APPLE_HEALTH",
            sportType: "running",
            startedAt: new Date("2026-07-20T08:00:00.000Z"),
            durationSec: 2_400,
          },
        ],
      ),
      userId: "user-1",
      priority: null,
      timezone: TZ,
      asOf: NOW,
      workouts: false,
    });
    expect(result.exercise).toBeNull();
  });

  it("reads steps, minutes and workouts in one statement", async () => {
    const client = db([]);
    await readActivityDays({
      db: client,
      userId: "user-1",
      priority: null,
      timezone: TZ,
      asOf: NOW,
    });
    expect(client.$queryRaw).toHaveBeenCalledTimes(1);
    expect(client.workout.findMany).not.toHaveBeenCalled();
  });

  it("collapses one session two sources recorded", async () => {
    const session = (id: string, source: string) => ({
      id,
      source,
      sportType: "running",
      startedAt: new Date("2026-07-20T08:00:00.000Z"),
      durationSec: 2_400,
      pauseDurationSec: null,
      avgHeartRate: null,
    });
    const result = await readActivityDays({
      db: db([], [session("a", "APPLE_HEALTH"), session("b", "STRAVA")]),
      userId: "user-1",
      priority: null,
      timezone: TZ,
      asOf: NOW,
    });
    expect(result.exercise?.workouts).toHaveLength(1);
    expect(result.exercise?.earliestDay).toBe("2026-07-20");
  });
});
