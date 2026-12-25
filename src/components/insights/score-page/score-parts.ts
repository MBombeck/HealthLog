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

import { scorePartLabelKey } from "@/lib/insights/score-detail/part-labels";
import type { ScoreDetailId } from "@/lib/insights/score-detail/types";
import { ownValue } from "@/lib/own-key";

/**
 * The name and glyph of each score part, by the key the server serves it
 * under. The names are the ones the API sends (`part-labels.ts`).
 * Client-safe.
 */
export interface ScorePartLook {
  labelKey: string;
  icon: LucideIcon;
}

const READINESS: Record<string, LucideIcon> = {
  rhr: Heart,
  hrv: Activity,
  sleep: Moon,
  respiratory: Wind,
  mood: Smile,
  load: Dumbbell,
  sleepDebt: BedDouble,
  temperature: Thermometer,
  spo2: Droplets,
};

const SLEEP: Record<string, LucideIcon> = {
  sufficiency: Clock,
  efficiency: BedDouble,
  consistency: Repeat,
  timing: AlarmClock,
  composition: Layers,
};

const PILLARS: Record<string, LucideIcon> = {
  BLOOD_PRESSURE: Gauge,
  GLYCAEMIA: Droplet,
  ACTIVITY: Footprints,
  // The activity pillar's two parts, named as their measurements are.
  ACTIVITY_STEPS: Footprints,
  ACTIVITY_EXERCISE: Dumbbell,
  SLEEP: Moon,
  ADIPOSITY: Ruler,
  WELLBEING: Smile,
  LIPIDS: FlaskConical,
};

/** The inputs a score without parts names in its method. */
const LOAD_INPUTS: Record<string, LucideIcon> = {
  hrv: READINESS.hrv!,
  resting_hr: READINESS.rhr!,
  workouts: Dumbbell,
  effort: Gauge,
};

const BY_METRIC: Record<ScoreDetailId, Record<string, LucideIcon>> = {
  READINESS,
  SLEEP_SCORE: SLEEP,
  HEALTH_SCORE: PILLARS,
  STRESS_SCORE: LOAD_INPUTS,
  STRAIN_SCORE: LOAD_INPUTS,
};

/** A part's look; an unknown key (a newer server) falls back to a plain glyph. */
export function scorePartLook(
  metric: ScoreDetailId,
  key: string,
): ScorePartLook | null {
  const labelKey = scorePartLabelKey(metric, key);
  const icon = ownValue(BY_METRIC[metric], key);
  return labelKey && icon ? { labelKey, icon } : null;
}
