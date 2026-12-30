/**
 * SparkyFitness day totals written through `writeNutrientDayTotals` under the
 * `SPARKYFITNESS` source.
 *
 * Meals in `meal_entries` (source `SPARKYFITNESS`) are summed per local day for
 * every syncable catalog nutrient except `water`, those of one connection a
 * day (`mealsOfDayApp`), so two instances are never added up. Daily water comes from
 * SparkyFitness's own water-intake endpoint and lands on the `water` code under
 * the same `SPARKYFITNESS` source.
 *
 * Because `SPARKYFITNESS` is in `DAY_TOTAL_SOURCES`, every nutrient reader's
 * `foldNutrientDay` counts only the largest day-total source across
 * SparkyFitness, Apple Health, Health Connect, and EXTERNAL, preventing double
 * counting while keeping manual water and supplements additive.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { importValue } from "@/lib/integrations/import-value";
import {
  NUTRIENT_CATALOG,
  SYNCABLE_NUTRIENT_CODES,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import {
  writeNutrientDayTotals,
  type ValidNutrientEntry,
} from "@/lib/nutrients/day-total-write";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { dayTotalFromMeals } from "@/lib/nutrition/meals/day-totals";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";

/** Meal-derived nutrient codes (water comes from the dedicated water endpoint). */
const MEAL_NUTRIENT_CODES: readonly NutrientCode[] =
  SYNCABLE_NUTRIENT_CODES.filter((code) => code !== "water");

const REFRESH_CHUNK_DAYS = 30;

/**
 * Recompute the `SPARKYFITNESS` meal day totals for `days` (local `YYYY-MM-DD`
 * keys in `timezone`) from the live `SPARKYFITNESS` meals.
 *
 * A nutrient whose daily sum drops to 0 removes its stored `SPARKYFITNESS` row
 * (`removes: true`) so deleted meals leave no stale total or phantom zero day.
 * Returns the count of inserted, updated, or removed day-total rows.
 */
export async function refreshSparkyFitnessMealDayTotals(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  timezone: string,
  days: ReadonlySet<string>,
): Promise<number> {
  const dayList = [...days].filter(isCalendarDateKey).sort();
  if (dayList.length === 0) return 0;

  let changed = 0;
  for (let i = 0; i < dayList.length; i += REFRESH_CHUNK_DAYS) {
    const chunk = dayList.slice(i, i + REFRESH_CHUNK_DAYS);
    const runChunk = (tx: Prisma.TransactionClient) =>
      refreshMealChunk(tx, userId, timezone, chunk);
    changed += await ("$transaction" in db
      ? underMeasurementLock(db, userId, runChunk)
      : runChunk(db));
  }
  return changed;
}

async function refreshMealChunk(
  tx: Prisma.TransactionClient,
  userId: string,
  timezone: string,
  dayList: readonly string[],
): Promise<number> {
  const wanted = new Set(dayList);
  const from = localDayWindow(dayList[0]!, timezone).dayStart;
  const to = localDayWindow(dayList[dayList.length - 1]!, timezone).dayEnd;

  const [meals, existingRows] = await Promise.all([
    tx.mealEntry.findMany({
      where: {
        userId,
        source: MEAL_SOURCE.SPARKYFITNESS,
        deletedAt: null,
        occurredAt: { gte: from, lt: to },
      },
      select: { occurredAt: true, sourceApp: true, nutrients: true },
    }),
    tx.nutrientIntakeDay.findMany({
      where: {
        userId,
        source: NUTRIENT_SOURCE.SPARKYFITNESS,
        day: { in: [...dayList] },
        nutrient: { in: [...MEAL_NUTRIENT_CODES] },
      },
      select: { day: true, nutrient: true, amount: true },
    }),
  ]);

  const mealsByDay = new Map<string, typeof meals>();
  for (const meal of meals) {
    const day = userDayKey(meal.occurredAt, timezone);
    if (!wanted.has(day)) continue;
    const list = mealsByDay.get(day) ?? [];
    list.push(meal);
    mealsByDay.set(day, list);
  }

  const stored = new Map<string, number>(
    existingRows.map((row) => [`${row.day}|${row.nutrient}`, row.amount]),
  );

  const entries: ValidNutrientEntry[] = [];
  let idx = 0;

  for (const day of dayList) {
    const sum = dayTotalFromMeals(mealsByDay.get(day) ?? []);
    for (const code of MEAL_NUTRIENT_CODES) {
      const def = NUTRIENT_CATALOG[code];
      const rawAmount = sum[code] ?? 0;
      const amount = importValue(rawAmount, 3);
      const prior = stored.get(`${day}|${code}`);

      if (!(amount >= 0 && amount <= def.plausibleDailyMax)) {
        continue;
      }

      if (amount === 0) {
        if (prior !== undefined) {
          entries.push({
            index: idx++,
            day,
            nutrient: code,
            amount: 0,
            unit: def.unit,
            externalSourceVersion: null,
            removes: true,
          });
        }
        continue;
      }

      if (prior !== undefined && prior === amount) continue;

      entries.push({
        index: idx++,
        day,
        nutrient: code,
        amount,
        unit: def.unit,
        externalSourceVersion: null,
      });
    }
  }

  if (entries.length === 0) return 0;

  const outcome = await writeNutrientDayTotals(
    userId,
    NUTRIENT_SOURCE.SPARKYFITNESS,
    entries,
    tx,
  );
  for (const status of outcome.statuses) {
    if (status.status === "failed" && !status.refused) {
      throw new Error("SparkyFitness meal day totals could not be written");
    }
  }
  return outcome.inserted + outcome.updated;
}

/**
 * Write validly fetched SparkyFitness daily water totals (`ml`) through
 * `writeNutrientDayTotals`. A day with 0 ml removes its stored `SPARKYFITNESS`
 * water row if one exists; days absent from `waterByDay` are untouched. An
 * amount another connection wrote gives way only to one at least as large.
 */
export async function writeSparkyFitnessWaterDayTotals(
  db: PrismaClient | Prisma.TransactionClient,
  userId: string,
  waterByDay: ReadonlyMap<string, number>,
  stamp: string,
): Promise<number> {
  const days = [...waterByDay.keys()].filter(isCalendarDateKey).sort();
  if (days.length === 0) return 0;

  const def = NUTRIENT_CATALOG.water;
  const runWrite = async (tx: Prisma.TransactionClient): Promise<number> => {
    const existingRows = await tx.nutrientIntakeDay.findMany({
      where: {
        userId,
        source: NUTRIENT_SOURCE.SPARKYFITNESS,
        nutrient: "water",
        day: { in: days },
      },
      select: { day: true, amount: true, externalSourceVersion: true },
    });
    const stored = new Map(existingRows.map((row) => [row.day, row]));

    const entries: ValidNutrientEntry[] = [];
    let idx = 0;
    for (const day of days) {
      const amount = importValue(waterByDay.get(day)!, 3);
      if (!(amount >= 0 && amount <= def.plausibleDailyMax)) continue;
      const prior = stored.get(day);
      const own = prior?.externalSourceVersion === stamp;
      if (prior && !own && amount < prior.amount) continue;
      if (amount === 0) {
        if (prior !== undefined) {
          entries.push({
            index: idx++,
            day,
            nutrient: "water",
            amount: 0,
            unit: def.unit,
            externalSourceVersion: null,
            removes: true,
          });
        }
        continue;
      }
      if (own && prior?.amount === amount) continue;
      entries.push({
        index: idx++,
        day,
        nutrient: "water",
        amount,
        unit: def.unit,
        externalSourceVersion: stamp,
      });
    }

    if (entries.length === 0) return 0;

    const outcome = await writeNutrientDayTotals(
      userId,
      NUTRIENT_SOURCE.SPARKYFITNESS,
      entries,
      tx,
    );
    for (const status of outcome.statuses) {
      if (status.status === "failed" && !status.refused) {
        throw new Error("SparkyFitness water day totals could not be written");
      }
    }
    return outcome.inserted + outcome.updated;
  };

  return "$transaction" in db
    ? underMeasurementLock(db, userId, runWrite)
    : runWrite(db);
}
