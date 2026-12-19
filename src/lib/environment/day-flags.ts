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
 *    meteorological "tropical night", AND warm for the place (v1.51, #2138):
 *    above the 90th percentile of the 30 stored nights before it at the same
 *    place. Where every night is tropical, the absolute mark alone flagged
 *    every night. While fewer than 14 nights at that place precede it, the
 *    absolute mark alone decides. Computed on the server over the stored
 *    nights (`hot-nights.ts`); clients read the result, never recompute it.
 *  - Very poor air: the European air-quality index reaching 80 at some hour
 *    of the day, the index's "very poor" band (60–80 is "poor", which a
 *    summer ozone afternoon reaches routinely).
 *  - High pollen: any kind at or above a coarse "high" mark, 100 grains/m³
 *    for the tree pollens (alder, birch, olive), 50 for grass, mugwort and
 *    ragweed. Approximate bands of the kind European pollen services use;
 *    individual sensitivity varies far more than these marks do.
 */

/** Minimum temperature (°C) at or above which a night counts as hot. */
export const HOT_NIGHT_MIN_C = 20;
/** Stored nights at the same place a night is compared with. */
export const HOT_NIGHT_HISTORY_NIGHTS = 30;
/** Fewer nights at the place than this: the absolute mark alone decides. */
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
 * One night against the minima of the stored nights before it at the same
 * place, oldest first (only the newest 30 count).
 */
export function isHotNight(
  tempMin: number | null,
  precedingAtPlace: readonly number[],
): boolean {
  if (tempMin == null || tempMin < HOT_NIGHT_MIN_C) return false;
  const history = precedingAtPlace.slice(-HOT_NIGHT_HISTORY_NIGHTS);
  if (history.length < HOT_NIGHT_MIN_HISTORY) return true;
  return tempMin > percentile(history, HOT_NIGHT_PERCENTILE);
}

/** A stored night: its date, a coarse place key (null = unknown), its minimum. */
export interface StoredNight {
  date: string;
  place: string | null;
  tempMin: number | null;
}

/**
 * The dates of the hot nights among `nights` (any order), each judged against
 * its own place's earlier nights in the same list. A night of unknown place
 * has no comparable history and joins none.
 */
export function hotNightDates(nights: readonly StoredNight[]): Set<string> {
  const byPlace = new Map<string, number[]>();
  const hot = new Set<string>();
  const ordered = [...nights].sort((a, b) => a.date.localeCompare(b.date));
  for (const night of ordered) {
    if (night.tempMin == null) continue;
    const history = night.place == null ? [] : (byPlace.get(night.place) ?? []);
    if (isHotNight(night.tempMin, history)) hot.add(night.date);
    if (night.place == null) continue;
    history.push(night.tempMin);
    if (history.length > HOT_NIGHT_HISTORY_NIGHTS) history.shift();
    byPlace.set(night.place, history);
  }
  return hot;
}

export function isVeryPoorAir(eaqiMax: number | null): boolean {
  return eaqiMax != null && eaqiMax >= VERY_POOR_AIR_EAQI;
}
