/**
 * The rings the start page's score row shows, chosen by the person: three by
 * default (Health score, sleep score, readiness), and as many more as they
 * like, up to every ring, in their own order. The choice lives in the
 * layout's existing fields, `heroRingOrder` (the chosen rings in order, the
 * Health score among them only when chosen) and `selectedScoreRings` (the
 * chosen rings other than the Health score); there is no second selection.
 * The server resolves what the row shows (`DailyMorning.heroRings`) and both
 * clients draw that.
 *
 * The rule, per the decision of 12.12.2026 (evening): the order is the
 * choice, at least one ring. An order with none falls back to the default.
 * The 1.50 default nobody chose (the Health score and today's doses) is
 * filled to three from the default, as the first 1.51 rule did, so a layout
 * saved before 1.51 still shows three. A chosen ring without a value today
 * has no place in the row (`@/lib/scores/shown`).
 *
 * Dependency-free (types only), so the layout module can import it without
 * a cycle.
 */
import type { HeroRingId, ScoreRingId } from "@/lib/dashboard-layout";

const HEALTH = "HEALTH_SCORE" as const;
const CYCLE = "CYCLE" as const;

/** Every ring the row can show, in the order the picker lists them. */
export const HERO_RING_CHOICES: readonly HeroRingId[] = [
  HEALTH,
  "SLEEP_SCORE",
  "READINESS",
  "RECOVERY_SCORE",
  "MED_COMPLIANCE",
  CYCLE,
];

/** The row of anyone who never chose: Health score, sleep score, readiness. */
export const DEFAULT_HERO_RINGS: readonly HeroRingId[] = [
  HEALTH,
  "SLEEP_SCORE",
  "READINESS",
];

/** What the row held before 1.51 for anyone who never chose. */
const LEGACY_DEFAULT: readonly HeroRingId[] = [HEALTH, "MED_COMPLIANCE"];

function isChoice(value: unknown): value is HeroRingId {
  return (
    typeof value === "string" &&
    (HERO_RING_CHOICES as readonly string[]).includes(value)
  );
}

function sameRings(a: readonly HeroRingId[], b: readonly HeroRingId[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * The chosen rings from a resolved order: its known, distinct rings in
 * order. None falls back to the default; the untouched 1.50 default is
 * filled to three from it.
 */
export function chosenHeroRings(order: readonly unknown[]): HeroRingId[] {
  const out: HeroRingId[] = [];
  for (const id of order) {
    if (isChoice(id) && !out.includes(id)) out.push(id);
  }
  if (out.length === 0) return [...DEFAULT_HERO_RINGS];
  if (sameRings(out, LEGACY_DEFAULT)) {
    for (const id of DEFAULT_HERO_RINGS) {
      if (out.length === DEFAULT_HERO_RINGS.length) break;
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

/**
 * The layout fields that store a choice: the order is the chosen rings, and
 * the selection holds the chosen rings other than the Health score.
 */
export function heroRingFields(chosen: readonly unknown[]): {
  selectedScoreRings: ScoreRingId[];
  heroRingOrder: HeroRingId[];
} {
  const rings = chosenHeroRings(chosen);
  return {
    selectedScoreRings: rings.filter((id): id is ScoreRingId => id !== HEALTH),
    heroRingOrder: rings,
  };
}

/**
 * Whether the cycle ring may be offered: `off` without the cycle module or a
 * cycle profile, `hidden` under the cycle's discreet mode (the start page
 * then never names the cycle), `offered` otherwise.
 */
export type CycleRingState = "off" | "hidden" | "offered";

/**
 * What the row shows and what the picker offers, from the resolved order
 * and the rings that have a value now. The row: the chosen rings with a
 * value, in order. The picker: every ring with a value, the chosen ones
 * whatever their value (a choice never disappears from its list), and the
 * cycle ring while the cycle is tracked. Under the discreet mode the cycle
 * ring is neither shown nor offered.
 */
export function resolveHeroRings(
  order: readonly unknown[],
  hasValue: (id: HeroRingId) => boolean,
  cycle: CycleRingState = "off",
): { chosen: HeroRingId[]; shown: HeroRingId[]; choices: HeroRingId[] } {
  const chosen = chosenHeroRings(order);
  const hidden = (id: HeroRingId) => id === CYCLE && cycle === "hidden";
  return {
    chosen,
    shown: chosen.filter((id) => !hidden(id) && hasValue(id)),
    choices: HERO_RING_CHOICES.filter(
      (id) =>
        !hidden(id) &&
        (hasValue(id) ||
          chosen.includes(id) ||
          (id === CYCLE && cycle === "offered")),
    ),
  };
}

/** How many rings an app built before the start page's own row draws. */
export const LEGACY_SCORE_RING_COUNT = 3;

/**
 * The rings the snapshot's `scoreRings` resolves for an app built before
 * `DailyMorning.heroRings`: the chosen score rings it knows, at most the
 * three it was built for. The cycle ring is the start page's alone.
 */
export function legacyScoreRingSelection(
  selected: readonly ScoreRingId[],
): ScoreRingId[] {
  return selected
    .filter((id) => id !== CYCLE)
    .slice(0, LEGACY_SCORE_RING_COUNT);
}
