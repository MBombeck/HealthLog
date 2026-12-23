/**
 * The three notable-day flags of the environment module (v1.42, #615): a
 * high pollen count, a hot night, and very poor air. The dashboard chips, the
 * Coach and MCP read's summary all count with these, so a day is "notable"
 * by one definition everywhere. Leaf module, safe on the client.
 *
 * Deliberately few and deliberately high: a flag is a quiet note about the
 * weather a day had, shown beside the person's own data, and a chip that is
 * on most summer days says nothing. None of them claims an effect on the
 * person: they describe the modelled outdoor air at a coarse location, which
 * is not anyone's personal exposure.
 *
 *  - Hot night: the day's minimum temperature at or above 20 °C, the
 *    meteorological "tropical night", AND warm for the place (#2138): above
 *    the 90th percentile of its reference, the first of these that holds at
 *    least 14 nights at the same place:
 *      1. the same season of the two years before, the same date ±15 days a
 *         year and two years back, the way the TN90p climate index compares;
 *      2. the place's cooler nights (below 20 °C) of the past year.
 *    With neither, no night is flagged: a new place shows a warm night only
 *    once it has something to compare with.
 *
 *    Why this chain: whatever the reference holds of the current weather
 *    lets a heat wave raise its own bar (the 30 nights before a night let a
 *    wave stop counting after four nights). The season a year back never
 *    holds the current wave, however long, and compares a summer with
 *    summers. Without a season yet, warm nights are kept out of the stand-in
 *    for the same reason, so a first-year heat wave counts every night; where
 *    every night is warm the stand-in is empty, and the tropics, where the
 *    absolute mark flagged every night, get no flag until a year is stored.
 *    A new place flags nothing until 14 nights below 20 °C are stored there:
 *    a trip of under two weeks never does, and a move to a warm place in
 *    summer may wait until autumn. The comparison is strict: a night equal
 *    to its reference's 90th percentile is not above it, so a place whose
 *    nights are all alike flags none.
 *
 *    Computed on the server over the stored nights (`hot-nights.ts`);
 *    clients read the result, never recompute it.
 *  - Very poor air: the European air-quality index reaching 80 at some hour
 *    of the day, the index's "very poor" band (60–80 is "poor", which a
 *    summer ozone afternoon reaches routinely).
 *  - High pollen: any kind at or above a coarse "high" mark, 100 grains/m³
 *    for the tree pollens (alder, birch, olive), 50 for grass, mugwort and
 *    ragweed. Approximate bands of the kind European pollen services use;
 *    individual sensitivity varies far more than these marks do.
 */

import { daysBetweenDateKeys } from "@/lib/tz/format";

/** Minimum temperature (°C) at or above which a night counts as hot. */
export const HOT_NIGHT_MIN_C = 20;
/** Years back the season is compared with. */
export const HOT_NIGHT_SEASON_YEARS = 2;
/** Days either side of the same date a year back that make the season. */
export const HOT_NIGHT_SEASON_HALF_WIDTH_DAYS = 15;
/** The first-year stand-in reaches back this many days. */
export const HOT_NIGHT_RECENT_FROM_DAYS = 365;
/** How far back the rule ever looks, in days. */
export const HOT_NIGHT_LOOKBACK_DAYS =
  HOT_NIGHT_SEASON_YEARS * 365 + HOT_NIGHT_SEASON_HALF_WIDTH_DAYS;
/** Fewer reference nights than this: no night is flagged. */
export const HOT_NIGHT_MIN_HISTORY = 14;
/** The share of the place's nights a hot night must lie above. */
export const HOT_NIGHT_PERCENTILE = 0.9;
/** European AQI at or above which the air counts as very poor. */
export const VERY_POOR_AIR_EAQI = 80;

/** The pollen kinds, in display order. */
export const POLLEN_KINDS = [
  "alder",
  "birch",
  "grass",
  "mugwort",
  "olive",
  "ragweed",
] as const;
export type PollenKind = (typeof POLLEN_KINDS)[number];

/** The grains/m³ at or above which each kind counts as high. */
export const POLLEN_HIGH_MARK: Readonly<Record<PollenKind, number>> = {
  alder: 100,
  birch: 100,
  olive: 100,
  grass: 50,
  mugwort: 50,
  ragweed: 50,
};

/** Pollen maxima of one day by kind; null = not covered. */
export type PollenByKind = Readonly<Record<PollenKind, number | null>>;

/** The day's highest pollen count over all kinds, or null when none covered. */
export function pollenMax(pollen: PollenByKind): number | null {
  let best: number | null = null;
  for (const kind of POLLEN_KINDS) {
    const value = pollen[kind];
    if (value != null && (best === null || value > best)) best = value;
  }
  return best;
}

/** The kinds at or above their high mark, in display order. */
export function highPollenKinds(pollen: PollenByKind): PollenKind[] {
  return POLLEN_KINDS.filter((kind) => {
    const value = pollen[kind];
    return value != null && value >= POLLEN_HIGH_MARK[kind];
  });
}

/** Linear-interpolation percentile of a non-empty list. */
function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (sorted.length - 1) * p;
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return sorted[low] + (sorted[high] - sorted[low]) * (rank - low);
}

/**
 * One night against the minima of its reference nights. Use
 * `hotNightDates`, which picks them.
 */
export function isHotNight(
  tempMin: number | null,
  reference: readonly number[],
): boolean {
  if (tempMin == null || tempMin < HOT_NIGHT_MIN_C) return false;
  if (reference.length < HOT_NIGHT_MIN_HISTORY) return false;
  return tempMin > percentile(reference, HOT_NIGHT_PERCENTILE);
}

/** A stored night: its date, a coarse place key (null = unknown), its minimum. */
export interface StoredNight {
  date: string;
  place: string | null;
  tempMin: number | null;
}

/** Whole days since the epoch of a YYYY-MM-DD key. */
function dayNumber(date: string): number {
  return daysBetweenDateKeys("1970-01-01", date);
}

/** The minima of the nights in `earlier` the rule compares `day` with. */
function referenceFor(
  earlier: ReadonlyArray<{ day: number; tempMin: number }>,
  day: number,
): number[] {
  const season = earlier.filter((n) => {
    for (let year = 1; year <= HOT_NIGHT_SEASON_YEARS; year += 1) {
      if (
        Math.abs(day - year * 365 - n.day) <= HOT_NIGHT_SEASON_HALF_WIDTH_DAYS
      ) {
        return true;
      }
    }
    return false;
  });
  if (season.length >= HOT_NIGHT_MIN_HISTORY)
    return season.map((n) => n.tempMin);
  return earlier
    .filter(
      (n) =>
        n.day >= day - HOT_NIGHT_RECENT_FROM_DAYS &&
        n.tempMin < HOT_NIGHT_MIN_C,
    )
    .map((n) => n.tempMin);
}

/**
 * The dates of the hot nights among `nights` (any order), each judged against
 * the earlier nights of its own place in the same list (see the module
 * comment for which). A caller judging nights from day D needs the list to
 * reach back to D minus `HOT_NIGHT_LOOKBACK_DAYS`. A night of unknown place
 * has no reference, is never flagged, and joins none.
 */
export function hotNightDates(nights: readonly StoredNight[]): Set<string> {
  const byPlace = new Map<string, Array<{ day: number; tempMin: number }>>();
  const hot = new Set<string>();
  const ordered = [...nights].sort((a, b) => a.date.localeCompare(b.date));
  for (const night of ordered) {
    if (night.tempMin == null) continue;
    const day = dayNumber(night.date);
    const earlier = night.place == null ? [] : (byPlace.get(night.place) ?? []);
    // Ascending order: what is older than the lookback now stays older.
    while (
      earlier.length > 0 &&
      earlier[0].day < day - HOT_NIGHT_LOOKBACK_DAYS
    ) {
      earlier.shift();
    }
    if (isHotNight(night.tempMin, referenceFor(earlier, day))) {
      hot.add(night.date);
    }
    if (night.place == null) continue;
    earlier.push({ day, tempMin: night.tempMin });
    byPlace.set(night.place, earlier);
  }
  return hot;
}

export function isVeryPoorAir(eaqiMax: number | null): boolean {
  return eaqiMax != null && eaqiMax >= VERY_POOR_AIR_EAQI;
}
