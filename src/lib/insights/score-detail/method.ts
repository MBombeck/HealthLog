/**
 * How each score is made, as the criteria rows of its "Calculation" sheet:
 * where the number comes from, the inputs with their weight and window, the
 * bands, the floor below which no score is made, and the cited standard.
 *
 * Read from the engines' own constants (the readiness and sleep weights,
 * the band floors), so the sheet cannot drift from the arithmetic. Pure.
 */
import {
  SCORE_BAND_DIRECTION,
  SCORE_GREEN_FLOOR,
  SCORE_YELLOW_FLOOR,
  type HealthLogScoreKind,
} from "@/lib/analytics/score/shared";
import type { ScorePillarWeight } from "@/lib/analytics/score/types";
import {
  READINESS_DAMPER_KEYS,
  READINESS_MIN_COMPONENTS,
  READINESS_WEIGHTS,
  type ReadinessBlendKey,
} from "@/lib/insights/derived/readiness";
import { READINESS_NIGHT_BASELINE_NIGHTS } from "@/lib/insights/derived/readiness-night";
import { CTL_DAYS, ATL_DAYS } from "@/lib/insights/training-load";
import { SLEEP_SUBSCORE_WEIGHTS } from "@/lib/insights/derived/sleep-score";
import type { WellnessScoreOrigin } from "@/lib/insights/derived/wellness-scores";

import { SCORE_INPUT_REFERENCES, SCORE_STANDARDS } from "./standards";
import type {
  ScoreDetailId,
  ScoreMethod,
  ScoreMethodCriterion,
  ScoreMethodInput,
} from "./types";

export const SCORE_DETAIL_KIND: Record<ScoreDetailId, HealthLogScoreKind> = {
  READINESS: "readiness",
  SLEEP_SCORE: "sleep",
  HEALTH_SCORE: "health",
  STRESS_SCORE: "stress",
  STRAIN_SCORE: "strain",
};

/** The baseline the readiness vitals are scored against, in days. */
const READINESS_BASELINE_DAYS = 30;
/** The window the sleep rhythm (consistency, timing) is read over. */
const SLEEP_RHYTHM_DAYS = 30;
/** The stress proxy's HRV reference window. */
const STRESS_BASELINE_DAYS = 7;
/** The strain anchor's chronic window. */
const STRAIN_CHRONIC_DAYS = 42;

/** The activity pillar's two parts: unweighted, read over the pillar's window. */
const ACTIVITY_PARTS = ["ACTIVITY_STEPS", "ACTIVITY_EXERCISE"] as const;

/** The three bands of a score kind, best first. */
export function scoreCriteria(
  kind: HealthLogScoreKind,
): ScoreMethodCriterion[] {
  const green = { min: SCORE_GREEN_FLOOR, max: 100 };
  const yellow = { min: SCORE_YELLOW_FLOOR, max: SCORE_GREEN_FLOOR - 1 };
  const red = { min: 0, max: SCORE_YELLOW_FLOOR - 1 };
  if (SCORE_BAND_DIRECTION[kind] === "higher-better") {
    return [
      { range: green, band: "green" },
      { range: yellow, band: "yellow" },
      { range: red, band: "red" },
    ];
  }
  // A load reads the other way round: 100 minus the score is banded.
  const flip = (r: { min: number; max: number }) => ({
    min: 100 - r.max,
    max: 100 - r.min,
  });
  return [
    { range: flip(green), band: "green" },
    { range: flip(yellow), band: "yellow" },
    { range: flip(red), band: "red" },
  ];
}

/** Nights the sleep debt balance runs over (`computeSleepDebt`). */
const SLEEP_DEBT_NIGHTS = 5;

function readinessInputs(): ScoreMethodInput[] {
  const against = READINESS_BASELINE_DAYS;
  // Resting pulse and HRV are read from the night against the device's own
  // nights; the day's value against 30 days stands in until it has them.
  const night = READINESS_NIGHT_BASELINE_NIGHTS;
  return [
    {
      key: "rhr",
      weight: READINESS_WEIGHTS.rhr,
      window: { unit: "night", count: 1, against: night },
    },
    {
      key: "hrv",
      weight: READINESS_WEIGHTS.hrv,
      window: { unit: "night", count: 1, against: night },
    },
    {
      key: "sleep",
      weight: READINESS_WEIGHTS.sleep,
      window: { unit: "night", count: 1, against: null },
    },
    {
      key: "mood",
      weight: READINESS_WEIGHTS.mood,
      window: { unit: "day", count: against, against: null },
    },
    {
      key: "respiratory",
      weight: READINESS_WEIGHTS.respiratory,
      window: { unit: "day", count: 1, against },
    },
    {
      key: "load",
      weight: READINESS_WEIGHTS.load,
      window: { unit: "day", count: ATL_DAYS, against: CTL_DAYS },
    },
    {
      key: "sleepDebt",
      weight: READINESS_WEIGHTS.sleepDebt,
      window: { unit: "night", count: SLEEP_DEBT_NIGHTS, against: null },
    },
    // The dampers carry no weight: they only take points off.
    ...READINESS_DAMPER_KEYS.map((key): ScoreMethodInput => ({
      key,
      weight: null,
      window: { unit: "day", count: 1, against },
    })),
  ];
}

function sleepInputs(): ScoreMethodInput[] {
  return [
    {
      key: "sufficiency",
      weight: SLEEP_SUBSCORE_WEIGHTS.sufficiency,
      window: { unit: "night", count: 1, against: null },
    },
    {
      key: "efficiency",
      weight: SLEEP_SUBSCORE_WEIGHTS.efficiency,
      window: { unit: "night", count: 1, against: null },
    },
    {
      key: "consistency",
      weight: SLEEP_SUBSCORE_WEIGHTS.consistency,
      window: { unit: "night", count: SLEEP_RHYTHM_DAYS, against: null },
    },
    {
      key: "composition",
      weight: SLEEP_SUBSCORE_WEIGHTS.composition,
      window: { unit: "night", count: 1, against: null },
    },
    {
      key: "timing",
      weight: SLEEP_SUBSCORE_WEIGHTS.timing,
      window: { unit: "night", count: 1, against: SLEEP_RHYTHM_DAYS },
    },
  ];
}

/**
 * The method of a score. The health score's inputs are the pillars the
 * account's own composition counts, with their weights and each pillar's
 * read window; a device's number carries no bands.
 */
export function scoreMethod(
  metric: ScoreDetailId,
  options: {
    origin?: WellnessScoreOrigin;
    healthWeights?: readonly ScorePillarWeight[];
    healthWindows?: ReadonlyMap<string, number>;
    /** The parts the account's modules leave in the readiness blend. */
    readinessParts?: readonly ReadinessBlendKey[];
  } = {},
): ScoreMethod {
  const kind = SCORE_DETAIL_KIND[metric];
  const origin =
    metric === "STRESS_SCORE" || metric === "STRAIN_SCORE"
      ? (options.origin ?? "estimate")
      : "computed";
  const criteria = origin === "device" ? [] : scoreCriteria(kind);
  const standard = SCORE_STANDARDS[metric];
  const references = SCORE_INPUT_REFERENCES[metric] ?? [];
  return {
    ...methodBody(metric, origin, criteria, standard, options),
    references,
  };
}

function methodBody(
  metric: ScoreDetailId,
  origin: ScoreMethod["origin"],
  criteria: ScoreMethodCriterion[],
  standard: ScoreMethod["standard"],
  options: {
    healthWeights?: readonly ScorePillarWeight[];
    healthWindows?: ReadonlyMap<string, number>;
    readinessParts?: readonly ReadinessBlendKey[];
  },
): Omit<ScoreMethod, "references"> {
  switch (metric) {
    case "READINESS": {
      const parts: readonly string[] =
        options.readinessParts ?? Object.keys(READINESS_WEIGHTS);
      return {
        origin,
        inputs: readinessInputs().filter(
          (input) => input.weight === null || parts.includes(input.key),
        ),
        criteria,
        minimum: {
          count: READINESS_MIN_COMPONENTS,
          of: parts.length,
        },
        standard,
      };
    }
    case "SLEEP_SCORE":
      return {
        origin,
        inputs: sleepInputs(),
        criteria,
        minimum: null,
        standard,
      };
    case "HEALTH_SCORE":
      return {
        origin,
        inputs: (options.healthWeights ?? []).flatMap((w) => {
          const window = {
            unit: "day" as const,
            count: options.healthWindows?.get(w.id) ?? 30,
            against: null,
          };
          // The activity pillar is the higher of two parts, not a blend of
          // them, so the parts carry no weight of their own.
          const parts = w.id === "ACTIVITY" ? ACTIVITY_PARTS : [];
          return [
            { key: w.id, weight: w.weight, window },
            ...parts.map((key) => ({ key, weight: null, window })),
          ];
        }),
        criteria,
        minimum: null,
        standard,
      };
    case "STRESS_SCORE":
      return {
        origin,
        inputs: [
          {
            key: "hrv",
            weight: null,
            window: { unit: "day", count: 1, against: STRESS_BASELINE_DAYS },
          },
        ],
        criteria,
        minimum: null,
        standard,
      };
    case "STRAIN_SCORE":
      return {
        origin,
        inputs: [
          {
            key: "workouts",
            weight: null,
            window: { unit: "day", count: 1, against: STRAIN_CHRONIC_DAYS },
          },
          {
            key: "effort",
            weight: null,
            window: { unit: "day", count: 1, against: STRAIN_CHRONIC_DAYS },
          },
          {
            key: "resting_hr",
            weight: null,
            window: { unit: "day", count: 1, against: null },
          },
        ],
        criteria,
        minimum: null,
        standard,
      };
  }
}
