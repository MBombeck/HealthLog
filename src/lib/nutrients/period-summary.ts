/**
 * What a range of nutrient days adds up to: the figures the nutrients page,
 * the detail page and the MCP `get_nutrients` tool show beside a series. Pure,
 * no database; `read.ts` feeds it folded days, and every other series reader
 * (the dashboard tiles, the correlation channels, the energy balance) takes
 * its days from `loggedNutrientDayTotals`.
 *
 * The rules, each in one place:
 *
 *   - A day without a row is missing, never zero intake. A logged zero counts
 *     (no coffee that day), except a Health Connect zero on a day without
 *     energy: the import writes 0 for a code a deleted meal took away, and
 *     that 0 says nothing was recorded, not that nothing was eaten.
 *   - Today is still running: it stays out of every mean, count and share.
 *   - The mean is per logged day (a reference describes usual intake over
 *     time, not single days).
 *   - The share of a target is shown from seven logged days on; below that
 *     the mean stands alone.
 *   - The person's own target beats the reference; the reference stays
 *     available beside it.
 *   - Coverage counts against the days with nutrition data (energy logged, or
 *     the code itself), so a code the food tracker rarely sends reads as
 *     rarely sent instead of as a low mean. Water, caffeine and alcohol often
 *     arrive without meals; theirs counts every day from their own first
 *     logged day.
 */
import {
  NUTRIENT_CATALOG,
  type NutrientCode,
  type ResolvedNutrientReference,
} from "@/lib/nutrients/catalog";
import {
  foldNutrientDays,
  type NutrientAmountBySource,
  type NutrientDayFold,
  type NutrientDayRow,
} from "@/lib/nutrients/day-total";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import type { NutrientTarget } from "@/lib/validations/nutrient-targets";

/** Logged days a share of the target needs before it is shown. */
export const NUTRIENT_SHARE_MIN_DAYS = 7;

/** Codes whose coverage runs from their own first logged day. */
const OWN_COVERAGE: ReadonlySet<NutrientCode> = new Set([
  "water",
  "caffeine",
  "alcohol",
]);

/**
 * Whether a folded day counts as recorded. `bySource` holds only the rows
 * that counted, so an empty split is a day without a row.
 */
export function isNutrientDayLogged(
  fold: { total: number; bySource: NutrientAmountBySource },
  energyLogged: boolean,
): boolean {
  const sources = Object.keys(fold.bySource);
  if (sources.length === 0) return false;
  if (fold.total > 0) return true;
  const onlyMealDerived = sources.every(
    (s) =>
      s === NUTRIENT_SOURCE.HEALTH_CONNECT ||
      s === NUTRIENT_SOURCE.SPARKYFITNESS,
  );
  return !onlyMealDerived || energyLogged;
}

/** Days with energy logged: the nutrition days coverage counts against. */
export function loggedEnergyDays(
  folds: ReadonlyMap<string, NutrientDayFold>,
): Set<string> {
  const days = new Set<string>();
  for (const [day, fold] of folds) {
    if (isNutrientDayLogged(fold, false)) days.add(day);
  }
  return days;
}

/**
 * Each nutrient's recorded days and their folded totals, for a reader that
 * turns day rows into a series: a day {@link isNutrientDayLogged} does not
 * count is absent, never a zero. Energy rows decide the nutrition days, so a
 * caller that wants another code's days reads energy alongside it.
 */
export function loggedNutrientDayTotals(
  rows: ReadonlyArray<NutrientDayRow & { nutrient: string; day: string }>,
): Map<string, Map<string, number>> {
  const energyDays = loggedEnergyDays(
    foldNutrientDays(
      rows.filter((row) => row.nutrient === "energy"),
      (row) => row.day,
    ),
  );
  const folds = foldNutrientDays(rows, (row) => `${row.nutrient}|${row.day}`);
  const out = new Map<string, Map<string, number>>();
  for (const [key, fold] of folds) {
    const [nutrient, day] = key.split("|");
    if (!isNutrientDayLogged(fold, energyDays.has(day))) continue;
    const days = out.get(nutrient) ?? new Map<string, number>();
    days.set(day, fold.total);
    out.set(nutrient, days);
  }
  return out;
}

/** The line a series is measured against, resolved once on the server. */
export interface EffectiveNutrientTarget {
  value: number;
  origin: "personal" | "reference";
  /** `target` = an amount to reach, `limit` = one to stay under. */
  direction: "target" | "limit";
}

export function effectiveNutrientTarget(
  personal: NutrientTarget | null,
  reference: ResolvedNutrientReference | null,
): EffectiveNutrientTarget | null {
  if (personal) {
    return {
      value: personal.value,
      origin: "personal",
      direction: personal.direction,
    };
  }
  if (!reference) return null;
  return {
    value: reference.value,
    origin: "reference",
    direction: reference.direction === "upperGuidance" ? "limit" : "target",
  };
}

export interface NutrientPeriodDay {
  day: string;
  amount: number;
  logged: boolean;
  aboveUpperLimit: boolean | null;
}

export interface NutrientPeriodSummary {
  /** Mean per logged day; null without one. */
  mean: number | null;
  loggedDays: number;
  /** The days the code could have been logged on (see the module note). */
  coverageDays: number;
  /** Rounded share of a `target`-direction line; null below seven days. */
  percent: number | null;
  percentOf: "personal" | "reference" | null;
  /** Logged days above a `limit`-direction line; null without one. */
  daysAboveLimit: number | null;
  /** Logged days above the upper intake level; null without one. */
  daysAboveUpperLimit: number | null;
  /** Logged days with more than zero (alcohol counts these). */
  daysWithIntake: number;
}

/**
 * Summarise the finished days of a range. `days` must already leave today
 * out; `nutritionDays` are the days with energy logged.
 */
export function summariseNutrientPeriod(args: {
  code: NutrientCode;
  days: ReadonlyArray<NutrientPeriodDay>;
  nutritionDays: ReadonlySet<string>;
  target: EffectiveNutrientTarget | null;
}): NutrientPeriodSummary {
  const { code, days, nutritionDays, target } = args;
  const logged = days.filter((d) => d.logged);
  const amounts = logged.map((d) => d.amount);
  const mean =
    amounts.length > 0
      ? amounts.reduce((sum, a) => sum + a, 0) / amounts.length
      : null;

  let coverageDays: number;
  if (OWN_COVERAGE.has(code)) {
    const first = days.findIndex((d) => d.logged);
    coverageDays = first < 0 ? 0 : days.length - first;
  } else {
    coverageDays = days.filter(
      (d) => d.logged || nutritionDays.has(d.day),
    ).length;
  }

  const percent =
    mean !== null &&
    target?.direction === "target" &&
    target.value > 0 &&
    logged.length >= NUTRIENT_SHARE_MIN_DAYS
      ? Math.round((mean / target.value) * 100)
      : null;

  return {
    mean,
    loggedDays: logged.length,
    coverageDays,
    percent,
    percentOf: percent === null ? null : (target?.origin ?? null),
    daysAboveLimit:
      target?.direction === "limit"
        ? amounts.filter((a) => a > target.value).length
        : null,
    daysAboveUpperLimit: NUTRIENT_CATALOG[code].upperLimit
      ? logged.filter((d) => d.aboveUpperLimit === true).length
      : null,
    daysWithIntake: amounts.filter((a) => a > 0).length,
  };
}

/** EFSA reference intake ranges, percent of energy (EFSA 2010). */
export const ENERGY_SHARE_RANGES = {
  carbohydrates: { min: 45, max: 60 },
  fat: { min: 20, max: 35 },
} as const;

export interface NutrientEnergyShares {
  /** Finished days with protein, carbohydrates and fat all logged. */
  days: number;
  carbohydrates: number;
  fat: number;
  protein: number;
  /** Null when no alcohol was logged on those days. */
  alcohol: number | null;
  /** Mean protein per kilogram of the latest weight; null without a weight. */
  proteinPerKg: number | null;
}

/**
 * The share of energy each macro carries over the days that log all three
 * (Atwater factors 4, 4, 9 and 7 kcal per gram), and protein per kilogram.
 * Null when no such day exists.
 */
export function energySharesOf(args: {
  protein: ReadonlyMap<string, number>;
  carbohydrates: ReadonlyMap<string, number>;
  fat: ReadonlyMap<string, number>;
  alcohol: ReadonlyMap<string, number>;
  weightKg: number | null;
}): NutrientEnergyShares | null {
  let days = 0;
  let protein = 0;
  let carbohydrates = 0;
  let fat = 0;
  let alcohol = 0;
  for (const [day, p] of args.protein) {
    const c = args.carbohydrates.get(day);
    const f = args.fat.get(day);
    if (c === undefined || f === undefined) continue;
    days += 1;
    protein += p;
    carbohydrates += c;
    fat += f;
    alcohol += args.alcohol.get(day) ?? 0;
  }
  const kcal = protein * 4 + carbohydrates * 4 + fat * 9 + alcohol * 7;
  if (days === 0 || kcal <= 0) return null;
  const share = (part: number) => Math.round((part / kcal) * 100);
  return {
    days,
    carbohydrates: share(carbohydrates * 4),
    fat: share(fat * 9),
    protein: share(protein * 4),
    alcohol: alcohol > 0 ? share(alcohol * 7) : null,
    proteinPerKg:
      args.weightKg && args.weightKg > 0
        ? protein / days / args.weightKg
        : null,
  };
}
