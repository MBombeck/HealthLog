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
 *    the 90th percentile of the nights stored at the same place 31 to 365
 *    days earlier. Where every night is tropical, the absolute mark alone
 *    flagged every night. While fewer than 14 such nights exist (a new place,
 *    a new account), the absolute mark alone decides.
 *
 *    Why that reference window: a reference that includes the recent nights
 *    lets a heat wave raise its own bar, so after four equally warm nights
 *    the wave stopped counting, exactly when many warm nights in a row
 *    matter. Leaving the last 30 days out keeps any ordinary heat wave out of
 *    its own reference. Leaving flagged nights out of a reference instead
 *    would feed back (each exclusion lowers the bar, which flags more) until
 *    every night counts. A calendar year rather than "the last N stored
 *    nights" also means a gap in the data never compares a summer night with
 *    the winter before the gap, and it bounds the read to about 400 rows.
 *    The comparison is strict: a night equal to its place's 90th percentile
 *    is not above it, so a place whose nights are all alike flags none.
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
/** The reference starts this many days before the night... */
export const HOT_NIGHT_REFERENCE_FROM_DAYS = 365;
/** ...and ends this many days before it, so a heat wave stays out of it. */
export const HOT_NIGHT_REFERENCE_GAP_DAYS = 31;
/** Fewer reference nights than this: the absolute mark alone decides. */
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
 * One night against the minima of its reference nights: the nights at the
 * same place 31 to 365 days earlier. Use `hotNightDates`, which picks them.
 */
export function isHotNight(
  tempMin: number | null,
  reference: readonly number[],
): boolean {
  if (tempMin == null || tempMin < HOT_NIGHT_MIN_C) return false;
  if (reference.length < HOT_NIGHT_MIN_HISTORY) return true;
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

/**
 * The dates of the hot nights among `nights` (any order), each judged against
 * the nights of its own place in the same list that lie 31 to 365 days
 * before it. A caller judging nights from day D needs the list to reach back
 * to D minus 365 days. A night of unknown place has no reference and joins
 * none.
 */
export function hotNightDates(nights: readonly StoredNight[]): Set<string> {
  const byPlace = new Map<string, Array<{ day: number; tempMin: number }>>();
  const hot = new Set<string>();
  const ordered = [...nights].sort((a, b) => a.date.localeCompare(b.date));
  for (const night of ordered) {
    if (night.tempMin == null) continue;
    const day = dayNumber(night.date);
    const earlier = night.place == null ? [] : (byPlace.get(night.place) ?? []);
    // Ascending order: what is older than the window now stays older.
    while (
      earlier.length > 0 &&
      earlier[0].day < day - HOT_NIGHT_REFERENCE_FROM_DAYS
    ) {
      earlier.shift();
    }
    const reference = earlier
      .filter(
        (n) =>
          n.day >= day - HOT_NIGHT_REFERENCE_FROM_DAYS &&
          n.day <= day - HOT_NIGHT_REFERENCE_GAP_DAYS,
      )
      .map((n) => n.tempMin);
    if (isHotNight(night.tempMin, reference)) hot.add(night.date);
    if (night.place == null) continue;
    earlier.push({ day, tempMin: night.tempMin });
    byPlace.set(night.place, earlier);
  }
  return hot;
}

export function isVeryPoorAir(eaqiMax: number | null): boolean {
  return eaqiMax != null && eaqiMax >= VERY_POOR_AIR_EAQI;
}
