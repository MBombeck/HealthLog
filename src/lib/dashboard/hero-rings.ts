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
 * The rule: the order is the
 * choice, at least one ring. An order with none falls back to the default.
 * The 1.50 default nobody chose (the Health score and today's doses) is
 * filled to three from the default, as the first 1.51 rule did, so a layout
 * saved before 1.51 still shows three. A chosen ring without a value today
 * has no place in the row (`@/lib/scores/shown`).
 *
 * The row is always full: when fewer than three chosen rings have a value,
 * the next rings with one fill it to three, in `HERO_RING_FILL` order
 * (Health score, sleep score, readiness, recovery, today's medications).
 * The cycle ring never fills a gap: it shows only when chosen. More than
 * three only when more were chosen.
 *
 * The 1.50 rules let a layout hold the Health score and three rings more but
 * drew three, so four stored rings mean four only when chosen under the 1.51
 * rules. Every save that carries the order marks the layout with
 * `heroRingsVersion` (`HERO_RINGS_VERSION`); an unmarked layout of that
 * shape shows its first three, in order (`legacyHeroRingCap`).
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

/**
 * The rings that may fill the row unasked, in order. The cycle ring is not
 * among them: it is shown only by the person's own choice.
 */
export const HERO_RING_FILL: readonly HeroRingId[] = HERO_RING_CHOICES.filter(
  (id) => id !== CYCLE,
);

/** The row of anyone who never chose: Health score, sleep score, readiness. */
export const DEFAULT_HERO_RINGS: readonly HeroRingId[] = [
  HEALTH,
  "SLEEP_SCORE",
  "READINESS",
];

/** The marker a save under the 1.51 ring rules leaves on the layout. */
export const HERO_RINGS_VERSION = 2 as const;

/** How many rings the row always holds when that many have a value. */
export const HERO_RING_ROW_MIN = 3;

/** The most rings the 1.50 rules stored, and the most they drew. */
const LEGACY_STORED = 4;
const LEGACY_DRAWN = 3;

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
 * The rings an unmarked layout shows. Only the shape the 1.50 rules could
 * store (the Health score and three of their rings) is cut to its first
 * three; more rings or the cycle ring can only come from a 1.51 choice.
 */
export function legacyHeroRingCap(rings: readonly HeroRingId[]): HeroRingId[] {
  const fromOldRules =
    rings.length === LEGACY_STORED &&
    rings.includes(HEALTH) &&
    !rings.includes(CYCLE);
  return fromOldRules ? rings.slice(0, LEGACY_DRAWN) : [...rings];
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
 * The layout's ring fields for a reconciled choice and the stored marker:
 * an unmarked layout shows what the 1.50 rules drew (`legacyHeroRingCap`),
 * and only the marker value is kept.
 */
export function heroRingLayout(
  chosen: readonly HeroRingId[],
  version: unknown,
): ReturnType<typeof heroRingFields> & {
  heroRingsVersion?: typeof HERO_RINGS_VERSION;
} {
  return version === HERO_RINGS_VERSION
    ? { ...heroRingFields(chosen), heroRingsVersion: HERO_RINGS_VERSION }
    : heroRingFields(legacyHeroRingCap(chosen));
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
 * value, in order, filled to `HERO_RING_ROW_MIN` with the next rings that
 * have one, in `HERO_RING_FILL` order. The picker: every ring with a value, the chosen ones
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
  const drawable = (id: HeroRingId) => !hidden(id) && hasValue(id);
  const shown = chosen.filter(drawable);
  for (const id of HERO_RING_FILL) {
    if (shown.length >= HERO_RING_ROW_MIN) break;
    if (!shown.includes(id) && drawable(id)) shown.push(id);
  }
  return {
    chosen,
    shown,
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
