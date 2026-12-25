/**
 * The message key of every score part's name, by the key the server serves
 * the part under. One table for the web's rows and for the `label` the API
 * sends beside each part. Client-safe.
 */
import { ownValue } from "@/lib/own-key";
import { SCORE_PILLAR_LABEL_KEYS } from "@/lib/score-config/labels";

import type { ScoreDetailId } from "./types";

const READINESS = {
  rhr: "insights.derived.composite.READINESS.component.rhr",
  hrv: "insights.derived.composite.READINESS.component.hrv",
  sleep: "insights.derived.composite.READINESS.component.sleep",
  respiratory: "insights.derived.composite.READINESS.component.respiratory",
  mood: "insights.derived.composite.READINESS.component.mood",
  load: "insights.derived.composite.READINESS.component.load",
  sleepDebt: "insights.derived.composite.READINESS.component.sleepDebt",
  temperature: "insights.derived.composite.READINESS.component.temperature",
  spo2: "insights.derived.composite.READINESS.component.spo2",
};

/** The inputs a score without parts names in its method. */
const LOAD_INPUTS = {
  hrv: READINESS.hrv,
  resting_hr: READINESS.rhr,
  workouts: "insights.scorePage.workouts",
  effort: "insights.scorePage.effort",
};

const PART_LABEL_KEYS: Record<ScoreDetailId, Record<string, string>> = {
  READINESS,
  SLEEP_SCORE: {
    sufficiency: "insights.derived.composite.SLEEP_SCORE.sub.sufficiency",
    efficiency: "insights.derived.composite.SLEEP_SCORE.sub.efficiency",
    consistency: "insights.derived.composite.SLEEP_SCORE.sub.consistency",
    timing: "insights.derived.composite.SLEEP_SCORE.sub.timing",
    composition: "insights.derived.composite.SLEEP_SCORE.sub.composition",
  },
  HEALTH_SCORE: {
    BLOOD_PRESSURE: SCORE_PILLAR_LABEL_KEYS.BLOOD_PRESSURE,
    GLYCAEMIA: SCORE_PILLAR_LABEL_KEYS.GLYCAEMIA,
    ACTIVITY: SCORE_PILLAR_LABEL_KEYS.ACTIVITY,
    // The activity pillar's two parts, named as their measurements are.
    ACTIVITY_STEPS: "measurements.typeSteps",
    ACTIVITY_EXERCISE: "measurements.typeExerciseMinutes",
    SLEEP: SCORE_PILLAR_LABEL_KEYS.SLEEP,
    ADIPOSITY: SCORE_PILLAR_LABEL_KEYS.ADIPOSITY,
    WELLBEING: SCORE_PILLAR_LABEL_KEYS.WELLBEING,
    LIPIDS: SCORE_PILLAR_LABEL_KEYS.LIPIDS,
  },
  STRESS_SCORE: LOAD_INPUTS,
  STRAIN_SCORE: LOAD_INPUTS,
};

/** The message key of a part's name; null for a key the table lacks. */
export function scorePartLabelKey(
  metric: ScoreDetailId,
  key: string,
): string | null {
  return ownValue(PART_LABEL_KEYS[metric], key) ?? null;
}
