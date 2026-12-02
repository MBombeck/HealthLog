/**
 * Reading meal entries (#1116): the list for a window, and the DTO.
 *
 * A day shows the meals of one source and one app: the ones its energy total
 * counts. The nutrient reads count only the largest whole-day source
 * (`foldNutrientDay`), and a Health Connect total sums one app's meals
 * (`mealsOfDayApp`), so two apps or two sources mirroring the same lunch
 * would otherwise list it twice, under a total that counts it once.
 */
import type { MealEntry, PrismaClient } from "@/generated/prisma/client";
import {
  NUTRIENT_CATALOG,
  NUTRIENT_CODES,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import {
  foldNutrientDay,
  type NutrientDayRow,
} from "@/lib/nutrients/day-total";
import { DAY_TOTAL_SOURCES } from "@/lib/nutrients/sources";
import { ownRecord } from "@/lib/own-key";
import {
  mealsOfDayApp,
  sumMealNutrients,
} from "@/lib/nutrition/meals/day-totals";
import {
  MEAL_SOURCE,
  isMealType,
  type MealEntryDTO,
  type MealNutrientAmount,
  type MealSource,
} from "@/lib/nutrition/meals/shared";
import { openMealName, storedNutrients } from "@/lib/nutrition/meals/write";
import { userDayKey } from "@/lib/tz/format";

const CODES: ReadonlySet<string> = new Set(NUTRIENT_CODES);
const SOURCES: ReadonlySet<string> = new Set(Object.values(MEAL_SOURCE));

/** The columns the DTO needs. */
export const MEAL_DTO_SELECT = {
  id: true,
  occurredAt: true,
  endedAt: true,
  nameEncrypted: true,
  mealType: true,
  source: true,
  nutrients: true,
} as const;

type MealDtoRow = Pick<MealEntry, keyof typeof MEAL_DTO_SELECT>;

export function toMealDTO(row: MealDtoRow): MealEntryDTO {
  const nutrients = ownRecord<MealNutrientAmount>();
  // Catalog order, so every client lists them the same way.
  const stored = storedNutrients(row.nutrients);
  for (const code of NUTRIENT_CODES) {
    const amount = stored[code];
    if (amount === undefined || !CODES.has(code)) continue;
    nutrients[code] = {
      amount,
      unit: NUTRIENT_CATALOG[code as NutrientCode].unit,
    };
  }
  return {
    id: row.id,
    occurredAt: row.occurredAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    name: openMealName(row.nameEncrypted),
    mealType: isMealType(row.mealType) ? row.mealType : "unknown",
    source: (SOURCES.has(row.source)
      ? row.source
      : MEAL_SOURCE.EXTERNAL) as MealSource,
    nutrients,
  };
}

type ShownMealRow = MealDtoRow & { sourceApp: string | null };

/**
 * Per local day, the meals the day's energy total counts; exported for the
 * unit suite. Each source keeps its counted app's meals; of the sources, the
 * one `foldNutrientDay` picks for energy wins, read from its stored energy
 * total where there is one and from its meals' energy otherwise (meals from
 * the iPhone or a bridge do not write a total of their own). Order is kept.
 */
export function mealsShownPerDay<T extends ShownMealRow>(
  meals: readonly T[],
  timezone: string,
  energyTotals: ReadonlyArray<NutrientDayRow & { day: string }>,
): T[] {
  const byDay = new Map<string, T[]>();
  for (const meal of meals) {
    const day = userDayKey(meal.occurredAt, timezone);
    const list = byDay.get(day) ?? [];
    list.push(meal);
    byDay.set(day, list);
  }
  const shown = new Set<T>();
  for (const [day, dayMeals] of byDay) {
    const counted = new Map<string, T[]>();
    for (const source of new Set(dayMeals.map((m) => m.source))) {
      counted.set(
        source,
        mealsOfDayApp(dayMeals.filter((m) => m.source === source)),
      );
    }
    const candidates: NutrientDayRow[] = [...counted].map(([source, list]) => ({
      source,
      amount:
        energyTotals.find((t) => t.day === day && t.source === source)
          ?.amount ??
        sumMealNutrients(list).energy ??
        0,
    }));
    const winner = Object.keys(foldNutrientDay(candidates).bySource)[0];
    for (const meal of counted.get(winner ?? "") ?? []) shown.add(meal);
  }
  return meals.filter((meal) => shown.has(meal));
}

/**
 * The live meals of one user in `[from, to)`, oldest first, one source and
 * app per day (`mealsShownPerDay`). The one read behind the meal list and
 * the day's meal rows.
 */
export async function readShownMeals(
  db: Pick<PrismaClient, "mealEntry" | "nutrientIntakeDay">,
  userId: string,
  timezone: string,
  window: { from: Date; to: Date; take: number },
): Promise<MealEntryDTO[]> {
  const rows = await db.mealEntry.findMany({
    where: {
      userId,
      deletedAt: null,
      occurredAt: { gte: window.from, lt: window.to },
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: { ...MEAL_DTO_SELECT, sourceApp: true },
    take: window.take,
  });
  if (rows.length === 0) return [];
  const days = [
    ...new Set(rows.map((r) => userDayKey(r.occurredAt, timezone))),
  ];
  const energyTotals = await db.nutrientIntakeDay.findMany({
    where: {
      userId,
      nutrient: "energy",
      source: { in: [...DAY_TOTAL_SOURCES] },
      day: { in: days },
    },
    select: { day: true, source: true, amount: true },
  });
  return mealsShownPerDay(rows, timezone, energyTotals).map(toMealDTO);
}
