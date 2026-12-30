/**
 * The exercise part of the activity pillar, as plain arithmetic.
 *
 * WHO 2020 (Bull et al., BJSM 54:1451) asks adults for 150 minutes of
 * moderate or 75 minutes of vigorous aerobic activity a week, one vigorous
 * minute standing for two moderate ones, and for muscle-strengthening on at
 * least two days. This file turns a window of workouts and device minutes
 * into those two quantities and nothing else; `activity.ts` decides what the
 * pillar does with them.
 *
 * Nothing is counted twice:
 *   - workouts arrive already collapsed across sources (the canonical
 *     workout read), and the remaining sessions of one day are united by
 *     time, so two overlapping sessions count their shared minutes once, at
 *     the higher intensity;
 *   - device minutes (Apple exercise minutes, Garmin and Withings moderate
 *     and vigorous minutes) arrive as one total per day with no time of day,
 *     and already contain the workouts the same watch recorded, so a day
 *     takes the larger of the two, never their sum.
 *
 * Pure: no clock, no database.
 */
import { tanakaHrMax } from "@/lib/insights/strain-score";
import type { WorkoutSportType } from "@/lib/validations/workout";
import { daysBetweenDateKeys, shiftDateKey, userDayKey } from "@/lib/tz/format";

import type { ExerciseDay, ExerciseWorkout } from "./types";

/** WHO 2020: the weekly aerobic minimum, in moderate-equivalent minutes. */
export const WHO_MODERATE_EQ_MIN = 150;
/** WHO 2020: the upper end of the recommended weekly range. */
export const WHO_MODERATE_EQ_HIGH = 300;
/** WHO 2020: muscle-strengthening days a week. */
export const STRENGTH_DAYS = 2;
/** Zhao 2020: aerobic work carries about three quarters of the benefit. */
export const AEROBIC_WEIGHT = 0.75;

/** 0 light (does not count), 1 moderate, 2 vigorous. */
export type Intensity = 0 | 1 | 2;

/**
 * The intensity of each sport without a pulse, from the 2024 Adult
 * Compendium of Physical Activities (Herrmann et al., J Sport Health Sci
 * 13:6): under 3 MET light, 3 to under 6 moderate, 6 and over vigorous
 * (the WHO 2020 thresholds). Where a sport spans both classes, as cycling,
 * swimming and rowing do, it is placed in the lower one; a pulse can lift
 * it, the table never does.
 *
 *   running 01 (≥ 8 MET), hiit / circuit 02 (≈ 8), stair stepper 02 (≈ 9),
 *   soccer 15 (7–10), basketball 15 (6–9), tennis 15 (7–8): vigorous.
 *   cycling 01 (3.5–6.8 leisure), swimming 18 (≈ 5.8 leisure), rowing
 *   ergometer 02 (4.8–7.5), hiking 17 (≈ 5.3), elliptical 02 (≈ 5.0),
 *   cross training 02, mixed cardio 02, dance 03 (≈ 5), badminton 15
 *   (≈ 5.5), golf walking 15 (≈ 4.8), walking 17 (3–5), resistance
 *   training 02 (3.5–6.0), rock climbing 17 (5.8 at low to moderate
 *   difficulty), surfing 18 (3–5): moderate.
 *   hatha yoga 02 (≈ 2.5), mind and body 02: light.
 *   "other" is a sport nobody named: moderate, the lowest class that counts.
 */
export const SPORT_INTENSITY: Record<WorkoutSportType, Intensity> = {
  running: 2,
  hiit: 2,
  stairClimber: 2,
  soccer: 2,
  basketball: 2,
  tennis: 2,
  cycling: 1,
  swimming: 1,
  rowing: 1,
  hiking: 1,
  elliptical: 1,
  crossTraining: 1,
  mixedCardio: 1,
  dance: 1,
  badminton: 1,
  golf: 1,
  surfing: 1,
  climbing: 1,
  walking: 1,
  strength: 1,
  other: 1,
  yoga: 0,
  mindAndBody: 0,
};

/** Sports that make a day a muscle-strengthening day. */
const STRENGTH_SPORTS: ReadonlySet<string> = new Set([
  "strength",
  "crossTraining",
  "climbing",
]);

/**
 * Garber 2011 (ACSM position stand, MSSE 43:1334): 64 % of maximal heart
 * rate starts moderate, 77 % starts vigorous.
 */
const HR_MODERATE = 0.64;
const HR_VIGOROUS = 0.77;

/**
 * A workout's intensity: the sport's class, lifted by the average pulse
 * against Tanaka's age-predicted maximum when both are known. The pulse
 * only lifts, because an average under-reads interval and strength work.
 */
export function workoutIntensity(
  workout: Pick<ExerciseWorkout, "sportType" | "avgHeartRate">,
  ageYears: number | null,
): Intensity {
  const base: Intensity =
    SPORT_INTENSITY[workout.sportType as WorkoutSportType] ?? 1;
  if (workout.avgHeartRate == null || ageYears == null) return base;
  const share = workout.avgHeartRate / tanakaHrMax(ageYears);
  const byPulse: Intensity =
    share >= HR_VIGOROUS ? 2 : share >= HR_MODERATE ? 1 : 0;
  return Math.max(base, byPulse) as Intensity;
}

interface Minutes {
  moderate: number;
  vigorous: number;
}

/**
 * One day's workouts as moderate and vigorous minutes, their time united:
 * each stretch of the day counts once, at the highest intensity of the
 * sessions covering it. A session's active time is its duration less its
 * pauses, laid from its start.
 */
export function unitedWorkoutMinutes(
  sessions: ReadonlyArray<{ start: number; end: number; intensity: Intensity }>,
): Minutes {
  const edges = [...new Set(sessions.flatMap((s) => [s.start, s.end]))].sort(
    (a, b) => a - b,
  );
  const out: Minutes = { moderate: 0, vigorous: 0 };
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const from = edges[i]!;
    const to = edges[i + 1]!;
    let level: Intensity = 0;
    for (const s of sessions) {
      if (s.start <= from && s.end >= to && s.intensity > level) {
        level = s.intensity;
      }
    }
    const minutes = (to - from) / 60_000;
    if (level === 2) out.vigorous += minutes;
    else if (level === 1) out.moderate += minutes;
  }
  return out;
}

export interface ExerciseWeek {
  /**
   * Moderate minutes a week, the mean over the window's days the training
   * record covers (four weeks, or fewer for a record that starts later).
   */
  moderateMinPerWeek: number;
  vigorousMinPerWeek: number;
  /** Muscle-strengthening days a week, the same mean. */
  strengthDaysPerWeek: number;
  /** Each covered week of the window as moderate-equivalent minutes. */
  weeklyEquivalents: number[];
  /** The newest window day with any counted minute, or null. */
  latestDay: string | null;
}

/**
 * The window's exercise, day by day and then per week. `startDay` and
 * `endDay` are the inclusive local-day keys of the activity window, which
 * is a whole number of weeks long.
 */
export function exerciseWeek(args: {
  startDay: string;
  endDay: string;
  timezone: string;
  ageYears: number | null;
  devices: readonly ExerciseDay[];
  workouts: readonly ExerciseWorkout[];
  /** The first day of the training record; a later start shortens the mean. */
  earliestDay?: string;
}): ExerciseWeek {
  const { startDay, endDay, timezone } = args;
  const inWindow = (day: string) => day >= startDay && day <= endDay;

  const sessionsByDay = new Map<
    string,
    Array<{ start: number; end: number; intensity: Intensity }>
  >();
  const strengthDays = new Set<string>();
  for (const workout of args.workouts) {
    // A session past midnight counts on the day it started.
    const day = userDayKey(workout.startedAt, timezone);
    if (!inWindow(day)) continue;
    if (STRENGTH_SPORTS.has(workout.sportType)) strengthDays.add(day);
    const activeSec = Math.max(
      0,
      workout.durationSec - Math.max(0, workout.pauseDurationSec ?? 0),
    );
    if (activeSec === 0) continue;
    const start = workout.startedAt.getTime();
    const list = sessionsByDay.get(day) ?? [];
    list.push({
      start,
      end: start + activeSec * 1000,
      intensity: workoutIntensity(workout, args.ageYears),
    });
    sessionsByDay.set(day, list);
  }

  const deviceByDay = new Map<string, Minutes>();
  for (const row of args.devices) {
    if (!inWindow(row.day)) continue;
    const slot = deviceByDay.get(row.day) ?? { moderate: 0, vigorous: 0 };
    slot.moderate += Math.max(0, row.moderate);
    slot.vigorous += Math.max(0, row.vigorous);
    deviceByDay.set(row.day, slot);
  }

  const days = new Set([...sessionsByDay.keys(), ...deviceByDay.keys()]);
  const weeks = [0, 0, 0, 0].map(() => ({ moderate: 0, vigorous: 0 }));
  let latestDay: string | null = null;
  for (const day of days) {
    const fromWorkouts = unitedWorkoutMinutes(sessionsByDay.get(day) ?? []);
    const fromDevice = deviceByDay.get(day) ?? { moderate: 0, vigorous: 0 };
    // The device total already holds the watch's own sessions: the larger
    // of the two is the day, never their sum.
    const pick =
      equivalent(fromDevice) >= equivalent(fromWorkouts)
        ? fromDevice
        : fromWorkouts;
    if (equivalent(pick) <= 0) continue;
    const week = weekIndex(startDay, day);
    weeks[week]!.moderate += pick.moderate;
    weeks[week]!.vigorous += pick.vigorous;
    if (latestDay === null || day > latestDay) latestDay = day;
  }

  // A record that starts inside the window is averaged over the days it
  // covers, so three weeks of 150 minutes read 150 a week, not 112.5.
  const from =
    args.earliestDay && args.earliestDay > startDay
      ? args.earliestDay
      : startDay;
  const coveredDays = daysBetweenDateKeys(from, endDay) + 1;
  const count = coveredDays / 7;
  return {
    moderateMinPerWeek: weeks.reduce((s, w) => s + w.moderate, 0) / count,
    vigorousMinPerWeek: weeks.reduce((s, w) => s + w.vigorous, 0) / count,
    strengthDaysPerWeek: strengthDays.size / count,
    weeklyEquivalents: weeks.slice(weekIndex(startDay, from)).map(equivalent),
    latestDay,
  };
}

/** Moderate-equivalent minutes: one vigorous minute counts as two. */
function equivalent(minutes: Minutes): number {
  return minutes.moderate + 2 * minutes.vigorous;
}

function weekIndex(startDay: string, day: string): number {
  for (let week = 3; week > 0; week -= 1) {
    if (day >= shiftDateKey(startDay, week * 7)) return week;
  }
  return 0;
}

export interface ExerciseScores {
  aerobic: number;
  strength: number;
  /** 0.75 aerobic + 0.25 strength, unrounded. */
  exercise: number;
}

/** The aerobic part, the strength part and their blend, each 0 to 100. */
export function exerciseScores(week: ExerciseWeek): ExerciseScores {
  const aerobic = Math.min(
    100,
    ((week.moderateMinPerWeek + 2 * week.vigorousMinPerWeek) /
      WHO_MODERATE_EQ_MIN) *
      100,
  );
  const strength = Math.min(
    100,
    (week.strengthDaysPerWeek / STRENGTH_DAYS) * 100,
  );
  return {
    aerobic,
    strength,
    exercise: AEROBIC_WEIGHT * aerobic + (1 - AEROBIC_WEIGHT) * strength,
  };
}
