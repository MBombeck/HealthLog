/**
 * Day totals from Health Connect meals (#1116).
 *
 * Health Connect keeps nutrition as `NutritionRecord`s, one per meal, and no
 * day totals; the iPhone sends day totals beside its meals. So that a Health
 * Connect account reads the same nutrient metrics, both Health Connect paths
 * (the Android sync and the export import) store the meals and then derive
 * each touched day's `HEALTH_CONNECT` total here, from that day's live meals:
 * one app per day (Health Connect's app priority where an export carries it,
 * else the app with the most meals, then the first by name), then that app's
 * sum per nutrient, energy and the macros included. Two apps mirroring the
 * same meals are therefore not added up, and
 * across sources the reads keep counting the largest day total
 * (`foldNutrientDay`), so an account that also syncs an iPhone or a bridge is
 * not counted twice either.
 *
 * Each total names the app it was summed from (`externalSourceVersion`, the
 * origin a Health Connect reading carries), so a surface can say which app
 * counted for a day.
 *
 * A code the day no longer holds is written as 0, so a deleted meal leaves
 * the total. Water is never touched here: it comes from hydration records,
 * not meals, and both paths write it through the same day-total write
 * ({@link writeHealthConnectDayTotals}).
 */
import type { DayTotalRefusal } from "@/lib/measurements/day-total-replaces";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import {
  NUTRIENT_CATALOG,
  SYNCABLE_NUTRIENT_CODES,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import {
  confirmTotals,
  writeNutrientDayTotals,
  type ConfirmedNutrientTotal,
  type ValidNutrientEntry,
} from "@/lib/nutrients/day-total-write";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { importValue } from "@/lib/integrations/import-value";
import { buildHealthConnectOrigin } from "@/lib/measurements/reading-origin";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { storedNutrients } from "@/lib/nutrition/meals/write";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { ownRecord } from "@/lib/own-key";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

/** The codes a meal can carry; water is the hydration records'. */
const MEAL_CODES: readonly NutrientCode[] = SYNCABLE_NUTRIENT_CODES.filter(
  (code) => code !== "water",
);

/** Lower ranks first; an app without a rank after every ranked one. */
export type AppRank = (sourceApp: string) => number;

/**
 * Pick the day's app and sum its meals; exported for the unit suite. The app
 * is the best ranked one where a ranking is given (Health Connect's own app
 * priority, read from an export), else the one with the most meals, then the
 * first by name.
 */
export function dayTotalFromMeals(
  meals: ReadonlyArray<{
    sourceApp: string | null;
    nutrients: Prisma.JsonValue;
  }>,
  appRank?: AppRank,
): Record<string, number> {
  return sumMealNutrients(mealsOfDayApp(meals, appRank));
}

/**
 * The meals of the one app a day counts: the best ranked app where a ranking
 * is given, else the one with the most meals, then the first by name. The
 * day total sums these, and the meal list shows only these
 * (`mealsShownPerDay`), so the rows under a total always add up to it.
 */
export function mealsOfDayApp<T extends { sourceApp: string | null }>(
  meals: readonly T[],
  appRank?: AppRank,
): T[] {
  const byApp = new Map<string, T[]>();
  for (const meal of meals) {
    const key = meal.sourceApp ?? "";
    const list = byApp.get(key) ?? [];
    list.push(meal);
    byApp.set(key, list);
  }
  const rank = (app: string) => (appRank ? appRank(app) : 0);
  const chosen = [...byApp.entries()].sort(
    ([a, x], [b, y]) =>
      rank(a) - rank(b) || y.length - x.length || a.localeCompare(b),
  )[0];
  return chosen?.[1] ?? [];
}

/** The per-code sum of the meals' stored nutrients. */
export function sumMealNutrients(
  meals: ReadonlyArray<{ nutrients: Prisma.JsonValue }>,
): Record<string, number> {
  const sum = ownRecord<number>();
  for (const meal of meals) {
    for (const [code, amount] of Object.entries(
      storedNutrients(meal.nutrients),
    )) {
      sum[code] = (sum[code] ?? 0) + amount;
    }
  }
  return sum;
}

/** Days per refresh read and write; keeps each `IN` and `OR` list short. */
const REFRESH_CHUNK_DAYS = 30;

/**
 * Recompute the `HEALTH_CONNECT` day totals of `days` (local day keys in
 * `timezone`) from the live Health Connect meals. Answers how many day rows
 * it wrote. One read per chunk of days, grouped by local day.
 *
 * The refresh is a pure function of the stored meals, so running it again
 * repairs whatever an earlier run left. It throws when a row could not be
 * written: the caller's request fails and its retry (or the caller's
 * transaction rollback) puts the total right, rather than a stale total
 * standing behind a success.
 *
 * Meals are read and their sum written under the account's write lock, the one
 * `writeMeals` holds: of two refreshes the later one reads every meal the
 * earlier one saw. A caller that passes its own transaction takes the lock
 * itself, before it touches a meal (`lockMeasurementUser`).
 */
export async function refreshHealthConnectDayTotals(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  timezone: string,
  days: ReadonlySet<string>,
  options: { appRank?: AppRank } = {},
): Promise<number> {
  // A meal stored with a year like 5 has no day key of ten characters, and as
  // text it would sort behind the days it shares a chunk with.
  const dayList = [...days].filter(isCalendarDateKey).sort();
  let written = 0;
  for (let i = 0; i < dayList.length; i += REFRESH_CHUNK_DAYS) {
    const chunk = dayList.slice(i, i + REFRESH_CHUNK_DAYS);
    const refresh = (tx: Prisma.TransactionClient) =>
      refreshChunk(tx, userId, timezone, chunk, options.appRank);
    written += await ("$transaction" in db
      ? underMeasurementLock(db, userId, refresh)
      : refresh(db));
  }
  return written;
}

async function refreshChunk(
  db: Prisma.TransactionClient,
  userId: string,
  timezone: string,
  dayList: readonly string[],
  appRank: AppRank | undefined,
): Promise<number> {
  const wanted = new Set(dayList);
  const from = localDayWindow(dayList[0]!, timezone).dayStart;
  const to = localDayWindow(dayList[dayList.length - 1]!, timezone).dayEnd;
  const meals = await db.mealEntry.findMany({
    where: {
      userId,
      source: MEAL_SOURCE.HEALTH_CONNECT,
      deletedAt: null,
      occurredAt: { gte: from, lt: to },
    },
    select: { occurredAt: true, sourceApp: true, nutrients: true },
  });
  const mealsByDay = new Map<string, typeof meals>();
  for (const meal of meals) {
    const day = userDayKey(meal.occurredAt, timezone);
    if (!wanted.has(day)) continue;
    const list = mealsByDay.get(day) ?? [];
    list.push(meal);
    mealsByDay.set(day, list);
  }
  const totals: HcDayTotal[] = [];
  for (const day of dayList) {
    const counted = mealsOfDayApp(mealsByDay.get(day) ?? [], appRank);
    const sum = sumMealNutrients(counted);
    const origin = buildHealthConnectOrigin({ package: counted[0]?.sourceApp });
    for (const code of MEAL_CODES) {
      totals.push({ day, code, amount: sum[code] ?? 0, origin });
    }
  }
  const outcomes = await writeHealthConnectDayTotals(db, userId, totals);
  return outcomes.filter(
    (o) => o.status === "inserted" || o.status === "updated",
  ).length;
}

/** One Health Connect day total: a day, a nutrient, its whole-day amount. */
export interface HcDayTotal {
  /** `YYYY-MM-DD`, the day in the account's zone. */
  day: string;
  code: NutrientCode;
  /** In the catalog's canonical unit. */
  amount: number;
  /** When the phone computed it. */
  computedAt?: Date;
  /**
   * The app the total was summed from, as `buildHealthConnectOrigin` spells
   * it; null for a total Health Connect aggregated over its apps (water) and
   * for a day without a meal left.
   */
  origin: string | null;
}

export type HcDayTotalOutcome =
  | { status: "inserted" | "updated" | "unchanged" }
  | {
      status: "skipped";
      reason: "out_of_range" | typeof UNWRITABLE_REASON | DayTotalRefusal;
    };

/**
 * The one write of the `HEALTH_CONNECT` day totals, for the meal refresh above
 * and for hydration (the Android sync's `HYDRATION_VOLUME_TOTAL`, the export's
 * hydration records). One outcome per entry, in order.
 *
 * The amount is rounded to three places and compared with the stored row:
 * nothing is written where it already holds the amount from the same app, or
 * where a day with no row is still 0, but for the later time of a confirmed
 * one. A 0 over a stored total writes 0 for a meal total; with
 * `zeroRemoves` (hydration) it removes the row instead, since Health Connect
 * sends 0 only when no record is left for the day, and a day with no record
 * has no figure rather than a figure of 0: the read then falls back to the
 * other sources, or shows none. A figure above the catalog's plausible daily
 * maximum is refused, never clamped. A total from an export (`fromExport`)
 * never lowers one a phone computed: it answers `unchanged`. Of two entries for one day and nutrient
 * the last stands. The write goes through `writeNutrientDayTotals` on `db`,
 * so a caller's transaction holds it. A total the database refuses because of
 * what it holds answers `unwritable` by itself; any other failed write throws,
 * rather than leave a stale total behind a success.
 */
export async function writeHealthConnectDayTotals(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  totals: readonly HcDayTotal[],
  options: { zeroRemoves?: boolean; fromExport?: boolean } = {},
): Promise<HcDayTotalOutcome[]> {
  const outcomes: HcDayTotalOutcome[] = new Array(totals.length);
  if (totals.length === 0) return outcomes;
  const stored = new Map(
    (
      await db.nutrientIntakeDay.findMany({
        where: {
          userId,
          source: NUTRIENT_SOURCE.HEALTH_CONNECT,
          day: { in: [...new Set(totals.map((t) => t.day))] },
          nutrient: { in: [...new Set(totals.map((t) => t.code))] },
        },
        select: {
          day: true,
          nutrient: true,
          amount: true,
          externalSourceVersion: true,
        },
      })
    ).map((r) => [`${r.day}|${r.nutrient}`, r]),
  );
  // The last entry per key stands; every entry of that key answers its fate.
  const last = new Map<string, number>();
  totals.forEach((t, i) => last.set(`${t.day}|${t.code}`, i));
  const entries: ValidNutrientEntry[] = [];
  const confirmed: ConfirmedNutrientTotal[] = [];
  for (const [key, i] of last) {
    const t = totals[i]!;
    const def = NUTRIENT_CATALOG[t.code];
    const amount = importValue(t.amount, 3);
    const prior = stored.get(key);
    // A row is compared with its app; a day without one owes no zero row for
    // the app's sake.
    const same =
      amount === (prior?.amount ?? 0) &&
      (!prior || prior.externalSourceVersion === t.origin);
    // NaN fails every comparison, so the band is asked the way round that
    // refuses it; the floor matches the meal write's.
    if (!(amount >= 0 && amount <= def.plausibleDailyMax)) {
      outcomes[i] = { status: "skipped", reason: "out_of_range" };
    } else if (same) {
      outcomes[i] = { status: "unchanged" };
      const { day, code: nutrient, computedAt } = t;
      if (computedAt) confirmed.push({ day, nutrient, amount, computedAt });
    } else {
      entries.push({
        index: i,
        day: t.day,
        nutrient: t.code,
        amount,
        unit: def.unit,
        externalSourceVersion: t.origin,
        computedAt: t.computedAt,
        removes: amount === 0 && options.zeroRemoves === true,
        fromExport: options.fromExport,
      });
    }
  }
  await confirmTotals(db, userId, NUTRIENT_SOURCE.HEALTH_CONNECT, confirmed);
  const written = await writeNutrientDayTotals(
    userId,
    NUTRIENT_SOURCE.HEALTH_CONNECT,
    entries,
    db,
  );
  for (const { index, status, refused } of written.statuses) {
    if (status === "failed") {
      if (!refused) {
        throw new Error("Health Connect day totals could not be written");
      }
      outcomes[index] = { status: "skipped", reason: UNWRITABLE_REASON };
      continue;
    }
    outcomes[index] =
      status === "inserted" || status === "updated"
        ? { status }
        : options.fromExport
          ? { status: "unchanged" }
          : { status: "skipped", reason: status };
  }
  totals.forEach((t, i) => {
    outcomes[i] ??= outcomes[last.get(`${t.day}|${t.code}`)!]!;
  });
  return outcomes;
}
