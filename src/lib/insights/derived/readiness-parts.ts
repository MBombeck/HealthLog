import type { ModuleKey } from "@/lib/modules/registry";

import type { UsualRangeMark } from "./types";

/**
 * Transparent component weights (renormalised over present components).
 * HRV leads, as in every published recovery method (WHOOP, Athlytic weigh
 * it above resting pulse); load and sleep debt are small additions.
 */
export const READINESS_WEIGHTS = {
  rhr: 0.2,
  hrv: 0.25,
  sleep: 0.2,
  respiratory: 0.1,
  mood: 0.1,
  load: 0.08,
  sleepDebt: 0.07,
} as const;

export type ReadinessBlendKey = keyof typeof READINESS_WEIGHTS;

/**
 * The module whose data a part is. A part of a switched-off module is not in
 * the blend at all: it is neither scored nor listed as missing, and the
 * weights of the others spread over it as for an input the account has never
 * had. The sleep rows still say when the night was, for the pulse and HRV
 * read in it.
 */
const READINESS_PART_MODULE: Record<ReadinessBlendKey, ModuleKey | null> = {
  rhr: null,
  hrv: null,
  sleep: "sleep",
  respiratory: null,
  mood: "mood",
  load: "workouts",
  sleepDebt: "sleep",
};

/** The parts the account's modules leave in the blend. */
export function readinessPartsFor(
  modules: Partial<Record<ModuleKey, boolean>>,
): ReadinessBlendKey[] {
  return (Object.keys(READINESS_WEIGHTS) as ReadinessBlendKey[]).filter(
    (key) => {
      const owner = READINESS_PART_MODULE[key];
      return owner === null || modules[owner] !== false;
    },
  );
}

/**
 * Whether a text may say that a part pulls readiness down. The one rule for
 * the Coach, the score texts, the start page and the briefing: a part at full
 * marks never does, and neither does a value within the person's usual range,
 * so no text says "as usual" and "unfavourable" about the same value.
 */
export function countsAgainst<
  T extends UsualRangeMark & { value: number | null },
>(part: T): part is T & { value: number } {
  return part.value !== null && part.value < 100 && !part.withinUsual;
}
