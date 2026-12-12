/**
 * The rings the start page's score row shows: always three, chosen by the
 * person from the rings that have a value. The choice lives in the layout's
 * existing fields, `heroRingOrder` (the order, the Health score included)
 * and `selectedScoreRings` (the chosen rings other than the Health score);
 * there is no second selection. The server resolves what the row shows
 * (`DailyMorning.heroRings`) and both clients draw that.
 *
 * The rule, per the decision of 12.12.2026: the first three rings of the
 * order are the chosen ones. An order with fewer is filled from the
 * default, Health score, sleep score, readiness, so a layout saved before
 * the rule (the old default was the Health score and today's doses) still
 * shows three. A chosen ring without a value today has no place in the row
 * (`@/lib/scores/shown`), so the row holds one to three.
 *
 * Dependency-free (types only), so the layout module can import it without
 * a cycle.
 */
import type { HeroRingId, ScoreRingId } from "@/lib/dashboard-layout";

/** How many rings the row is chosen to hold. */
export const HERO_RING_COUNT = 3;

const HEALTH = "HEALTH_SCORE" as const;

/** Every ring the row can show, in the order the picker lists them. */
export const HERO_RING_CHOICES: readonly HeroRingId[] = [
  HEALTH,
  "SLEEP_SCORE",
  "READINESS",
  "RECOVERY_SCORE",
  "MED_COMPLIANCE",
];

/** The row of anyone who never chose: Health score, sleep score, readiness. */
export const DEFAULT_HERO_RINGS: readonly HeroRingId[] = [
  HEALTH,
  "SLEEP_SCORE",
  "READINESS",
];

function isChoice(value: unknown): value is HeroRingId {
  return (
    typeof value === "string" &&
    (HERO_RING_CHOICES as readonly string[]).includes(value)
  );
}

/**
 * The three chosen rings from a resolved order: its first three known,
 * distinct rings, filled from the default when it holds fewer.
 */
export function chosenHeroRings(order: readonly unknown[]): HeroRingId[] {
  const out: HeroRingId[] = [];
  for (const id of [...order, ...DEFAULT_HERO_RINGS]) {
    if (out.length === HERO_RING_COUNT) break;
    if (isChoice(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * The layout fields that store a choice of three: the order leads with the
 * chosen rings (the Health score, when not chosen, follows as fourth, which
 * the order resolver keeps there), and the selection holds the chosen rings
 * other than the Health score.
 */
export function heroRingFields(chosen: readonly HeroRingId[]): {
  selectedScoreRings: ScoreRingId[];
  heroRingOrder: HeroRingId[];
} {
  const rings = chosenHeroRings(chosen);
  return {
    selectedScoreRings: rings.filter((id): id is ScoreRingId => id !== HEALTH),
    heroRingOrder: rings.includes(HEALTH) ? rings : [...rings, HEALTH],
  };
}

/**
 * What the row shows and what the picker offers, from the resolved order
 * and the rings that have a value now. The row: the chosen rings with a
 * value, in order. The picker: every ring with a value, and the chosen ones
 * whatever their value, so a choice never disappears from its list.
 */
export function resolveHeroRings(
  order: readonly unknown[],
  hasValue: (id: HeroRingId) => boolean,
): { chosen: HeroRingId[]; shown: HeroRingId[]; choices: HeroRingId[] } {
  const chosen = chosenHeroRings(order);
  return {
    chosen,
    shown: chosen.filter(hasValue),
    choices: HERO_RING_CHOICES.filter(
      (id) => hasValue(id) || chosen.includes(id),
    ),
  };
}
