import type { Derived } from "@/lib/insights/derived/types";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import {
  exerciseScores,
  exerciseWeek,
  WHO_MODERATE_EQ_HIGH,
  WHO_MODERATE_EQ_MIN,
} from "./exercise-minutes";
import type { ActivityParts, ActivityPillarInput, PillarValue } from "./types";
import {
  clampScore,
  coverage,
  DAY_MS,
  failedPillar,
  insufficientPillar,
  okPillar,
  readingSpread,
} from "./shared";
import { mean } from "@/lib/stats/central";

export const ACTIVITY_WINDOW_DAYS = 28;
export const ACTIVITY_MIN_DAYS = 21;
export const OLDER_ADULT_AGE = 60;
export const YOUNGER_STEP_PLATEAU = 10_000;
export const OLDER_STEP_PLATEAU = 8_000;
/**
 * How far the exercise part may lift the pillar above the steps part.
 * Ekelund 2016 (Lancet 388:1302): exercise offsets a sitting day only in
 * part, so full points through exercise need about 5,000 steps a day, the
 * line under which a lifestyle counts as sedentary (Tudor-Locke 2004).
 */
export const EXERCISE_LIFT_CAP = 50;
/**
 * The exercise part reads when its earliest record falls on or before this
 * day of the window, so it covers at least `ACTIVITY_MIN_DAYS` of it. A day
 * without minutes after that is a real zero, not a gap.
 */
const EXERCISE_LATEST_START_OFFSET = ACTIVITY_WINDOW_DAYS - ACTIVITY_MIN_DAYS;

/**
 * The activity window: the `ACTIVITY_WINDOW_DAYS` completed local days that
 * end yesterday, as inclusive `YYYY-MM-DD` keys. Today is left out because
 * its step total is still growing: counting it pulled every score computed
 * during the day down by a partial day.
 */
export function activityWindowKeys(
  asOf: Date,
  timezone: string,
): { startDay: string; endDay: string } {
  const today = userDayKey(asOf, timezone);
  return {
    startDay: shiftDateKey(today, -ACTIVITY_WINDOW_DAYS),
    endDay: shiftDateKey(today, -1),
  };
}

/**
 * The pillar from its two parts: the higher one, the exercise part held to
 * `EXERCISE_LIFT_CAP` points above the steps part. Steps and exercise
 * minutes are two views of one amount of movement (Ekelund 2019), so a run
 * counted in both is taken once rather than added, and the pillar never
 * falls below the steps part alone. With one part readable, that part.
 */
export function combineActivity(
  steps: number | null,
  exercise: number | null,
): { score: number; decidedBy: "steps" | "exercise"; capped: boolean } | null {
  if (steps === null && exercise === null) return null;
  if (exercise === null) {
    return { score: steps!, decidedBy: "steps", capped: false };
  }
  if (steps === null) {
    return {
      score: clampScore(exercise),
      decidedBy: "exercise",
      capped: false,
    };
  }
  const lifted = clampScore(Math.min(exercise, steps + EXERCISE_LIFT_CAP));
  if (lifted <= steps)
    return { score: steps, decidedBy: "steps", capped: false };
  return {
    score: lifted,
    decidedBy: "exercise",
    capped: exercise > steps + EXERCISE_LIFT_CAP,
  };
}

interface StepsPart {
  score: number;
  observed: number;
  plateau: number;
  noiseFloor: number;
  latestDay: string;
  days: number;
}

function stepsPart(
  input: ActivityPillarInput,
  window: { startDay: string; endDay: string },
): StepsPart | null {
  const points = input.days.filter(
    (point) => point.day <= window.endDay && point.day >= window.startDay,
  );
  if (points.length < ACTIVITY_MIN_DAYS) return null;
  const values = points.map((point) => point.value);
  // The day floor above guarantees days here.
  const observed = mean(values)!;
  const plateau =
    input.ageYears != null && input.ageYears >= OLDER_ADULT_AGE
      ? OLDER_STEP_PLATEAU
      : YOUNGER_STEP_PLATEAU;
  return {
    score: clampScore((observed / plateau) * 100),
    observed,
    plateau,
    noiseFloor: Math.max(
      1,
      Math.round(((0.5 * readingSpread(values)) / plateau) * 100),
    ),
    latestDay: [...points].sort((a, b) => b.day.localeCompare(a.day))[0]!.day,
    days: points.length,
  };
}

function exercisePart(
  input: ActivityPillarInput,
  window: { startDay: string; endDay: string },
) {
  const exercise = input.exercise;
  if (!exercise) return null;
  const covered = shiftDateKey(window.startDay, EXERCISE_LATEST_START_OFFSET);
  if (exercise.earliestDay > covered) return null;
  const week = exerciseWeek({
    ...window,
    timezone: input.timezone,
    ageYears: input.ageYears,
    devices: exercise.devices,
    workouts: exercise.workouts,
    earliestDay: exercise.earliestDay,
  });
  const scores = exerciseScores(week);
  return {
    week,
    scores,
    sources: exercise.sources,
    historyDays:
      exercise.earliestDay <= window.startDay
        ? ACTIVITY_WINDOW_DAYS
        : ACTIVITY_WINDOW_DAYS -
          (Date.parse(exercise.earliestDay) - Date.parse(window.startDay)) /
            DAY_MS,
    noiseFloor: Math.max(
      1,
      Math.round(
        ((0.5 * readingSpread(week.weeklyEquivalents)) / WHO_MODERATE_EQ_MIN) *
          100,
      ),
    ),
  };
}

const ONE_DECIMAL = (value: number) => Math.round(value * 10) / 10;

export function computeActivityPillar(
  input: ActivityPillarInput,
): Derived<PillarValue> {
  if (input.readFailed) {
    return failedPillar({
      id: "ACTIVITY",
      asOf: input.asOf,
      windowDays: ACTIVITY_WINDOW_DAYS,
    });
  }

  const window = activityWindowKeys(input.asOf, input.timezone);
  const steps = stepsPart(input, window);
  const exercise = exercisePart(input, window);
  const combined = combineActivity(
    steps?.score ?? null,
    exercise?.scores.exercise ?? null,
  );
  if (combined === null) {
    const present = input.days.filter(
      (point) => point.day <= window.endDay && point.day >= window.startDay,
    ).length;
    return insufficientPillar({
      id: "ACTIVITY",
      source: input.source,
      asOf: input.asOf,
      windowDays: ACTIVITY_WINDOW_DAYS,
      requiredInputs: ACTIVITY_MIN_DAYS,
      presentInputs: present,
      historyDays: present,
      missing: [`${Math.max(0, ACTIVITY_MIN_DAYS - present)} days`],
      reason:
        input.days.length > 0 ? "below_day_floor_or_stale" : "not_tracked",
    });
  }

  const activityParts: ActivityParts = {
    decidedBy: combined.decidedBy,
    capped: combined.capped,
    steps: steps
      ? {
          score: steps.score,
          stepsPerDay: Math.round(steps.observed),
          plateau: steps.plateau,
        }
      : null,
    exercise: exercise
      ? {
          score: clampScore(exercise.scores.exercise),
          aerobicScore: clampScore(exercise.scores.aerobic),
          strengthScore: clampScore(exercise.scores.strength),
          moderateMinPerWeek: Math.round(exercise.week.moderateMinPerWeek),
          vigorousMinPerWeek: Math.round(exercise.week.vigorousMinPerWeek),
          strengthDaysPerWeek: ONE_DECIMAL(exercise.week.strengthDaysPerWeek),
        }
      : null,
  };
  const deltaIdentity = steps
    ? exercise
      ? "ACTIVITY_STEPS_EXERCISE"
      : "ACTIVITY_STEPS"
    : "ACTIVITY_EXERCISE";

  const decided =
    combined.decidedBy === "steps"
      ? stepsValue(steps!, input.sources)
      : exerciseValue(exercise!, window.endDay);
  return okPillar({
    id: "ACTIVITY",
    source: input.source,
    asOf: input.asOf,
    windowDays: ACTIVITY_WINDOW_DAYS,
    coverage: coverage({
      requiredInputs: ACTIVITY_MIN_DAYS,
      presentInputs: ACTIVITY_MIN_DAYS,
      historyDays: Math.max(steps?.days ?? 0, exercise?.historyDays ?? 0),
    }),
    value: {
      score: combined.score,
      ...decided,
      activityParts,
      deltaEligible: true,
      deltaIdentity,
    },
  });
}

function stepsValue(steps: StepsPart, sources: string[]) {
  return {
    observed: {
      value: Math.round(steps.observed),
      unit: "steps/day",
      label: `${Math.round(steps.observed).toLocaleString("en-US")} steps/day`,
      asOf: `${steps.latestDay}T00:00:00.000Z`,
      sources,
    },
    reference: {
      kind: "guideline-band" as const,
      low: 0,
      high: steps.plateau,
      label: `benefit plateaus by ${steps.plateau.toLocaleString("en-US")} steps/day`,
      source: "Paluch 2022",
    },
    noiseFloor: steps.noiseFloor,
  };
}

function exerciseValue(
  exercise: NonNullable<ReturnType<typeof exercisePart>>,
  endDay: string,
) {
  const perWeek = Math.round(
    exercise.week.moderateMinPerWeek + 2 * exercise.week.vigorousMinPerWeek,
  );
  return {
    observed: {
      value: perWeek,
      unit: "min/week",
      label: `${perWeek.toLocaleString("en-US")} min/week`,
      asOf: `${exercise.week.latestDay ?? endDay}T00:00:00.000Z`,
      sources: exercise.sources,
    },
    reference: {
      kind: "guideline-band" as const,
      low: WHO_MODERATE_EQ_MIN,
      high: WHO_MODERATE_EQ_HIGH,
      label: `${WHO_MODERATE_EQ_MIN} to ${WHO_MODERATE_EQ_HIGH} moderate-equivalent min/week`,
      source: "WHO 2020",
    },
    noiseFloor: exercise.noiseFloor,
  };
}
