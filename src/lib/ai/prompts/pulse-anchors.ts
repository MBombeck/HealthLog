/**
 * The resting-pulse line of the briefing's guideline section, written from
 * the one range (`ADULT_RESTING_PULSE`), as `bp-anchors.ts` does for blood
 * pressure.
 */
import { ADULT_RESTING_PULSE } from "@/lib/analytics/resting-pulse-range";

const { low, high, unremarkableLow } = ADULT_RESTING_PULSE;

export const ADULT_RESTING_PULSE_TEXT = {
  en: `${low}-${high} bpm is normal; ${unremarkableLow}-${low - 1} is unremarkable, do not call it low.`,
  de: `${low}-${high} bpm ist normal; ${unremarkableLow}-${low - 1} ist unauffällig, nenne es nicht zu niedrig.`,
} as const;
