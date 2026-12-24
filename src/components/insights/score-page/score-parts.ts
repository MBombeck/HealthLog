import {
  Activity,
  AlarmClock,
  BedDouble,
  Clock,
  Droplet,
  Droplets,
  Dumbbell,
  FlaskConical,
  Footprints,
  Gauge,
  Heart,
  Layers,
  Moon,
  Repeat,
  Ruler,
  Smile,
  Thermometer,
  Wind,
  type LucideIcon,
} from "lucide-react";

import type { ScoreDetailId } from "@/lib/insights/score-detail/types";
import { SCORE_PILLAR_LABEL_KEYS } from "@/lib/score-config/labels";

/**
 * The name and glyph of each score part, by the key the server serves it
 * under. Names come from the bundles the rest of the app already uses for
 * the same parts. Client-safe.
 */
export interface ScorePartLook {
  labelKey: string;
  icon: LucideIcon;
}

const READINESS: Record<string, ScorePartLook> = {
  rhr: {
    labelKey: "insights.derived.composite.READINESS.component.rhr",
    icon: Heart,
  },
  hrv: {
    labelKey: "insights.derived.composite.READINESS.component.hrv",
    icon: Activity,
  },
  sleep: {
    labelKey: "insights.derived.composite.READINESS.component.sleep",
    icon: Moon,
  },
  respiratory: {
    labelKey: "insights.derived.composite.READINESS.component.respiratory",
    icon: Wind,
  },
  mood: {
    labelKey: "insights.derived.composite.READINESS.component.mood",
    icon: Smile,
  },
  load: {
    labelKey: "insights.derived.composite.READINESS.component.load",
    icon: Dumbbell,
  },
  sleepDebt: {
    labelKey: "insights.derived.composite.READINESS.component.sleepDebt",
    icon: BedDouble,
  },
  temperature: {
    labelKey: "insights.derived.composite.READINESS.component.temperature",
    icon: Thermometer,
  },
  spo2: {
    labelKey: "insights.derived.composite.READINESS.component.spo2",
    icon: Droplets,
  },
};

const SLEEP: Record<string, ScorePartLook> = {
  sufficiency: {
    labelKey: "insights.derived.composite.SLEEP_SCORE.sub.sufficiency",
    icon: Clock,
  },
  efficiency: {
    labelKey: "insights.derived.composite.SLEEP_SCORE.sub.efficiency",
    icon: BedDouble,
  },
  consistency: {
    labelKey: "insights.derived.composite.SLEEP_SCORE.sub.consistency",
    icon: Repeat,
  },
  timing: {
    labelKey: "insights.derived.composite.SLEEP_SCORE.sub.timing",
    icon: AlarmClock,
  },
  composition: {
    labelKey: "insights.derived.composite.SLEEP_SCORE.sub.composition",
    icon: Layers,
  },
};

const HEALTH: Record<string, ScorePartLook> = {
  BLOOD_PRESSURE: {
    labelKey: SCORE_PILLAR_LABEL_KEYS.BLOOD_PRESSURE,
    icon: Gauge,
  },
  GLYCAEMIA: { labelKey: SCORE_PILLAR_LABEL_KEYS.GLYCAEMIA, icon: Droplet },
  ACTIVITY: { labelKey: SCORE_PILLAR_LABEL_KEYS.ACTIVITY, icon: Footprints },
  // The activity pillar's two parts, named as their measurements are.
  ACTIVITY_STEPS: { labelKey: "measurements.typeSteps", icon: Footprints },
  ACTIVITY_EXERCISE: {
    labelKey: "measurements.typeExerciseMinutes",
    icon: Dumbbell,
  },
  SLEEP: { labelKey: SCORE_PILLAR_LABEL_KEYS.SLEEP, icon: Moon },
  ADIPOSITY: { labelKey: SCORE_PILLAR_LABEL_KEYS.ADIPOSITY, icon: Ruler },
  WELLBEING: { labelKey: SCORE_PILLAR_LABEL_KEYS.WELLBEING, icon: Smile },
  LIPIDS: { labelKey: SCORE_PILLAR_LABEL_KEYS.LIPIDS, icon: FlaskConical },
};

/** The inputs a score without parts names in its method. */
const LOAD_INPUTS: Record<string, ScorePartLook> = {
  hrv: READINESS.hrv!,
  resting_hr: READINESS.rhr!,
  workouts: { labelKey: "insights.scorePage.workouts", icon: Dumbbell },
  effort: { labelKey: "insights.scorePage.effort", icon: Gauge },
};

const BY_METRIC: Record<ScoreDetailId, Record<string, ScorePartLook>> = {
  READINESS,
  SLEEP_SCORE: SLEEP,
  HEALTH_SCORE: HEALTH,
  STRESS_SCORE: LOAD_INPUTS,
  STRAIN_SCORE: LOAD_INPUTS,
};

/** A part's look; an unknown key (a newer server) falls back to a plain glyph. */
export function scorePartLook(
  metric: ScoreDetailId,
  key: string,
): ScorePartLook | null {
  return Object.hasOwn(BY_METRIC[metric], key) ? BY_METRIC[metric][key]! : null;
}
