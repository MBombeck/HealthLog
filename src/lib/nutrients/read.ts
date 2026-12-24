/**
 * The nutrient reads every surface shares: `GET /api/nutrients`,
 * `GET /api/nutrients/daily` and the MCP `get_nutrients` tool.
 *
 * A day can carry one row per source (migration 0249 put `source` in the
 * key), so every read folds a day's rows through `foldNutrientDay` (the
 * largest day-total source counts, additive sources add on top), keeps the
 * split by source, and judges the day against the nutrient's upper intake
 * level. The judgement is made here,
 * once, so no client and no prompt ever compares a number against a limit
 * of its own.
 */
import { prisma } from "@/lib/db";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";
import type { BinaryReferenceSex } from "@/lib/profile/sex";
import {
  NUTRIENT_CATALOG,
  NUTRIENT_CODES,
  isAboveUpperLimit,
  isNutrientCode,
  resolveNutrientReference,
  type NutrientCode,
  type NutrientUpperLimit,
} from "@/lib/nutrients/catalog";
import {
  foldNutrientDays,
  type NutrientAmountBySource,
  type NutrientDayFold as DayFold,
} from "@/lib/nutrients/day-total";
import {
  effectiveNutrientTarget,
  energySharesOf,
  isNutrientDayLogged,
  summariseNutrientPeriod,
  type EffectiveNutrientTarget,
  type NutrientEnergyShares,
  type NutrientPeriodDay,
  type NutrientPeriodSummary,
} from "@/lib/nutrients/period-summary";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { readNutrientTargets } from "@/lib/nutrients/targets";
import { describeReadingOrigin } from "@/lib/measurements/reading-origin";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import {
  parseNutrientTargets,
  type NutrientTarget,
} from "@/lib/validations/nutrient-targets";

export type { NutrientAmountBySource };

interface StoredRow {
  nutrient: string;
  day: string;
  amount: number;
  unit: string;
  source: string;
}

/** Whether one folded day is above the code's upper limit (null without one). */
function dayAboveLimit(code: NutrientCode, fold: DayFold): boolean | null {
  return isAboveUpperLimit(code, {
    total: fold.total,
    supplemental: fold.bySource[NUTRIENT_SOURCE.SUPPLEMENT] ?? 0,
  });
}

/** The window's first day key, anchored on the caller's local today. */
export function nutrientWindowStart(timezone: string, days: number): string {
  return shiftDateKey(userDayKey(new Date(), timezone), -(days - 1));
}

/**
 * Windows up to this many days stay dense from their first day (the contract
 * since v1.29); a longer one, the "All" range, starts at the record's first
 * day instead of ten years of empty days.
 */
export const NUTRIENT_DENSE_MAX_DAYS = 90;

/** The first day the record holds any nutrient row, or null. */
async function readFirstNutrientDay(userId: string): Promise<string | null> {
  const first = await prisma.nutrientIntakeDay.findFirst({
    where: { userId },
    orderBy: { day: "asc" },
    select: { day: true },
  });
  return first?.day ?? null;
}

/**
 * The person's own targets and the weight they are scaled by: the weight
 * tile's headline, of the latest day the ladder's source. One account read
 * serves both.
 */
async function readTargetsAndWeight(userId: string) {
  const person = await prisma.user.findUnique({
    where: { id: userId },
    select: { nutrientTargetsJson: true, sourcePriorityJson: true },
  });
  const [latest] = await readLatestCanonical(
    userId,
    person?.sourcePriorityJson ?? null,
    null,
    ["WEIGHT"],
  );
  return {
    targets: parseNutrientTargets(person?.nutrientTargetsJson ?? null),
    weightKg: latest?.value ?? null,
  };
}

/** Days with energy logged: the nutrition days coverage counts against. */
function loggedEnergyDays(folds: ReadonlyMap<string, DayFold>): Set<string> {
  const days = new Set<string>();
  for (const [day, fold] of folds) {
    if (isNutrientDayLogged(fold, false)) days.add(day);
  }
  return days;
}

export interface NutrientOverviewRow {
  nutrient: NutrientCode;
  unit: string;
  latestDay: string;
  latestAmount: number;
  daysWithData: number;
  latestBySource: NutrientAmountBySource;
  upperLimit: NutrientUpperLimit | null;
  latestAboveUpperLimit: boolean | null;
  /** The finished days of the window, summarised (`period-summary.ts`). */
  summary: NutrientPeriodSummary;
  effectiveTarget: EffectiveNutrientTarget | null;
}

/**
 * Per nutrient with data inside the window: the latest day, its total and its
 * split, the count of distinct days with data, the upper-limit verdict for
 * the latest day, and the summary of the window's finished days against the
 * person's own target or the reference. Catalog order; a stored code that
 * fell out of the catalog is dropped rather than mislabelled. Also the
 * energy shares of the macros over the same days.
 */
export async function readNutrientOverview(
  userId: string,
  timezone: string,
  days: number,
  sex: BinaryReferenceSex | null,
): Promise<{
  nutrients: NutrientOverviewRow[];
  rowCount: number;
  energyShares: NutrientEnergyShares | null;
  firstDay: string | null;
}> {
  const since = nutrientWindowStart(timezone, days);
  const today = userDayKey(new Date(), timezone);
  const [rows, { targets, weightKg }, firstDay] = await Promise.all([
    prisma.nutrientIntakeDay.findMany({
      where: { userId, day: { gte: since } },
      orderBy: [{ nutrient: "asc" }, { day: "desc" }],
      select: {
        nutrient: true,
        unit: true,
        day: true,
        amount: true,
        source: true,
      },
    }) as Promise<StoredRow[]>,
    readTargetsAndWeight(userId),
    readFirstNutrientDay(userId),
  ]);

  const byCode = new Map<string, { unit: string; rows: StoredRow[] }>();
  for (const row of rows) {
    const entry = byCode.get(row.nutrient);
    if (entry) entry.rows.push(row);
    else byCode.set(row.nutrient, { unit: row.unit, rows: [row] });
  }
  const foldsOf = (code: string) =>
    foldNutrientDays(byCode.get(code)?.rows ?? [], (row) => row.day);
  const energyDays = loggedEnergyDays(foldsOf("energy"));

  /** A code's finished, logged days as day → amount. */
  const loggedAmounts = new Map<string, Map<string, number>>();
  const nutrients: NutrientOverviewRow[] = [];
  for (const code of NUTRIENT_CODES) {
    if (!isNutrientCode(code)) continue;
    const entry = byCode.get(code);
    if (!entry) continue;
    const folds = foldsOf(code);
    // Rows arrive day-DESC inside each nutrient: the first row is the latest
    // day.
    const latestDay = entry.rows[0].day;
    const latest = folds.get(latestDay) ?? { total: 0, bySource: {} };

    const periodDays: NutrientPeriodDay[] = [];
    const amounts = new Map<string, number>();
    for (let day = since; day < today; day = shiftDateKey(day, 1)) {
      const fold = folds.get(day);
      const logged = fold
        ? isNutrientDayLogged(fold, energyDays.has(day))
        : false;
      if (logged && fold) amounts.set(day, fold.total);
      periodDays.push({
        day,
        amount: fold?.total ?? 0,
        logged,
        aboveUpperLimit: fold ? dayAboveLimit(code, fold) : null,
      });
    }
    loggedAmounts.set(code, amounts);

    const target = effectiveNutrientTarget(
      targets[code] ?? null,
      resolveNutrientReference(code, sex),
    );
    nutrients.push({
      nutrient: code,
      unit: entry.unit,
      latestDay,
      latestAmount: latest.total,
      daysWithData: folds.size,
      latestBySource: latest.bySource,
      upperLimit: NUTRIENT_CATALOG[code].upperLimit,
      latestAboveUpperLimit: dayAboveLimit(code, latest),
      summary: summariseNutrientPeriod({
        code,
        days: periodDays,
        nutritionDays: energyDays,
        target,
      }),
      effectiveTarget: target,
    });
  }

  const empty = new Map<string, number>();
  const energyShares = energySharesOf({
    protein: loggedAmounts.get("protein") ?? empty,
    carbohydrates: loggedAmounts.get("carbohydrates") ?? empty,
    fat: loggedAmounts.get("fat") ?? empty,
    alcohol: loggedAmounts.get("alcohol") ?? empty,
    weightKg,
  });

  return { nutrients, rowCount: rows.length, energyShares, firstDay };
}

export interface NutrientDailyEntry {
  day: string;
  amount: number;
  bySource: NutrientAmountBySource;
  /**
   * The app the day's Health Connect total was summed from, by name; null
   * where another source counted or the total names none.
   */
  sourceApp: string | null;
  aboveUpperLimit: boolean | null;
  /** Whether the day holds a recorded amount; false is missing, not zero. */
  logged: boolean;
  /** Today, still running: outside the summary. */
  partial: boolean;
}

/**
 * One nutrient's day series over the window: one entry per calendar day, 0
 * and an empty split on a day without data (`logged: false`), each judged
 * against the upper limit; the target the person set for the nutrient, or
 * null; and the summary of the finished days against that target or the
 * reference. A window above `NUTRIENT_DENSE_MAX_DAYS` starts at the record's
 * first day.
 */
export async function readNutrientDaily(
  userId: string,
  timezone: string,
  nutrient: NutrientCode,
  days: number,
  sex: BinaryReferenceSex | null,
): Promise<{
  days: NutrientDailyEntry[];
  rowCount: number;
  personalTarget: NutrientTarget | null;
  effectiveTarget: EffectiveNutrientTarget | null;
  summary: NutrientPeriodSummary;
  firstDay: string | null;
}> {
  const since = nutrientWindowStart(timezone, days);
  const today = userDayKey(new Date(), timezone);
  const codes = nutrient === "energy" ? [nutrient] : [nutrient, "energy"];
  const [rows, targets, firstDay] = await Promise.all([
    prisma.nutrientIntakeDay.findMany({
      where: { userId, nutrient: { in: codes }, day: { gte: since } },
      select: {
        nutrient: true,
        day: true,
        amount: true,
        source: true,
        externalSourceVersion: true,
      },
    }),
    readNutrientTargets(userId),
    readFirstNutrientDay(userId),
  ]);

  const own =
    nutrient === "energy"
      ? rows
      : rows.filter((row) => row.nutrient !== "energy");
  const folds = foldNutrientDays(own, (row) => row.day);
  const appByDay = new Map(
    own.flatMap((row): Array<[string, string]> => {
      const app = describeReadingOrigin(
        row.source,
        row.externalSourceVersion,
      )?.app;
      return row.source === NUTRIENT_SOURCE.HEALTH_CONNECT && app
        ? [[row.day, app]]
        : [];
    }),
  );
  const energyDays = loggedEnergyDays(
    nutrient === "energy"
      ? folds
      : foldNutrientDays(
          rows.filter((row) => row.nutrient === "energy"),
          (row) => row.day,
        ),
  );

  let start = since;
  if (days > NUTRIENT_DENSE_MAX_DAYS) {
    start = firstDay === null ? today : firstDay > since ? firstDay : since;
  }

  const series: NutrientDailyEntry[] = [];
  for (let day = start; day <= today; day = shiftDateKey(day, 1)) {
    const fold = folds.get(day) ?? { total: 0, bySource: {} };
    series.push({
      day,
      amount: fold.total,
      bySource: fold.bySource,
      // Only where the Health Connect total is the one that counted.
      sourceApp:
        fold.bySource[NUTRIENT_SOURCE.HEALTH_CONNECT] === undefined
          ? null
          : (appByDay.get(day) ?? null),
      aboveUpperLimit: dayAboveLimit(nutrient, fold),
      logged: isNutrientDayLogged(fold, energyDays.has(day)),
      partial: day === today,
    });
  }

  const personalTarget = targets[nutrient] ?? null;
  const effectiveTarget = effectiveNutrientTarget(
    personalTarget,
    resolveNutrientReference(nutrient, sex),
  );
  return {
    days: series,
    rowCount: own.length,
    personalTarget,
    effectiveTarget,
    summary: summariseNutrientPeriod({
      code: nutrient,
      days: series.filter((d) => !d.partial),
      nutritionDays: energyDays,
      target: effectiveTarget,
    }),
    firstDay,
  };
}
