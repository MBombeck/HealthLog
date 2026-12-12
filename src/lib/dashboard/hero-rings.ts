/**
 * The rings the start page's score row shows: always three, chosen by the
 * person from the rings that have a value, stored on the dashboard layout
 * as `heroRings` and resolved on the server (`DailyMorning.heroRings`).
 *
 * The stored choice is exactly three distinct ids; anything else (a legacy
 * blob, a malformed client) reads as the default, the row as it was before
 * the choice existed: Health score, sleep score, readiness. A chosen ring
 * without a value today has no place in the row (`@/lib/scores/shown`), so
 * the row holds one to three. Client-safe and dependency-free, so the
 * layout module can import it without a cycle.
 */
import type { HeroRingId } from "@/lib/dashboard-layout";

/** How many rings the row is chosen to hold. */
export const HERO_RING_COUNT = 3;

/** Every ring the row can show, in the order the picker lists them. */
export const HERO_RING_CHOICES: readonly HeroRingId[] = [
  "HEALTH_SCORE",
  "SLEEP_SCORE",
  "READINESS",
  "RECOVERY_SCORE",
  "MED_COMPLIANCE",
];

/** The row before the choice existed, and the choice of anyone who never made one. */
export const DEFAULT_HERO_RINGS: readonly HeroRingId[] = [
  "HEALTH_SCORE",
  "SLEEP_SCORE",
  "READINESS",
];

function isChoice(value: unknown): value is HeroRingId {
  return (
    typeof value === "string" &&
    (HERO_RING_CHOICES as readonly string[]).includes(value)
  );
}

/** Whether a value is a valid choice: exactly three distinct known rings. */
export function isHeroRingChoice(value: unknown): value is HeroRingId[] {
  return (
    Array.isArray(value) &&
    value.length === HERO_RING_COUNT &&
    value.every(isChoice) &&
    new Set(value).size === HERO_RING_COUNT
  );
}

/** The stored choice, or the default when it is not a valid one. */
export function coerceHeroRings(value: unknown): HeroRingId[] {
  return isHeroRingChoice(value) ? [...value] : [...DEFAULT_HERO_RINGS];
}

/**
 * What the row shows and what the picker offers, from the stored choice and
 * the rings that have a value now. The row: the chosen rings with a value,
 * in the chosen order. The picker: every ring with a value, and the chosen
 * ones whatever their value, so a choice never disappears from its list.
 */
export function resolveHeroRings(
  stored: unknown,
  hasValue: (id: HeroRingId) => boolean,
): { chosen: HeroRingId[]; shown: HeroRingId[]; choices: HeroRingId[] } {
  const chosen = coerceHeroRings(stored);
  return {
    chosen,
    shown: chosen.filter(hasValue),
    choices: HERO_RING_CHOICES.filter(
      (id) => hasValue(id) || chosen.includes(id),
    ),
  };
}
