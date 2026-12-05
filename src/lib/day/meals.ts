/**
 * The day's meals as day events (#1116): one row each, at its time, in the
 * day's "happened" list. The server sends the facts and the client words
 * them: `title` is the meal's own name, or empty when it has none (the client
 * then names the meal type); `meta` is `<mealType> <kcal> <protein g>`, a dash
 * for a missing number. The row opens the meal on the nutrients page, where
 * the after-meal view lives.
 *
 * Meals ride the values section and the nutrients module, as the day's
 * nutrient totals do. They are a detail of those totals and are never added
 * into them; the day lists only the meals its total counts
 * (`readShownMeals`), the same rows as the meal list.
 */
import type { DayEvent } from "@/lib/day/contract";
import { prisma } from "@/lib/db";
import { recordHref } from "@/lib/links/hrefs";
import { readShownMeals } from "@/lib/nutrition/meals/read";
import type { MealEntryDTO } from "@/lib/nutrition/meals/shared";

/** The `meta` code of a meal row; exported for the unit suite. */
export function mealEventMeta(meal: MealEntryDTO): string {
  const num = (code: string) => {
    const v = meal.nutrients[code]?.amount;
    return v === undefined ? "-" : String(Math.round(v));
  };
  return `${meal.mealType} ${num("energy")} ${num("protein")}`;
}

export function mealDayEvent(meal: MealEntryDTO): DayEvent {
  return {
    at: meal.occurredAt,
    kind: "meal",
    section: "values",
    id: meal.id,
    title: meal.name ?? "",
    meta: mealEventMeta(meal),
    note: null,
    docs: [],
    href: recordHref("meal", meal.id),
  };
}

export async function readDayMeals(
  userId: string,
  timezone: string,
  dayStart: Date,
  dayEnd: Date,
): Promise<DayEvent[]> {
  const meals = await readShownMeals(prisma, userId, timezone, {
    from: dayStart,
    to: dayEnd,
    take: 100,
  });
  return meals.map(mealDayEvent);
}
