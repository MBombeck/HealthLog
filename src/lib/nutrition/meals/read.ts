/**
 * Reading meal entries (#1116): the list for a window, and the DTO.
 */
import type { MealEntry, PrismaClient } from "@/generated/prisma/client";
import {
  NUTRIENT_CATALOG,
  NUTRIENT_CODES,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import { ownRecord } from "@/lib/own-key";
import {
  MEAL_SOURCE,
  isMealType,
  type MealEntryDTO,
  type MealNutrientAmount,
  type MealSource,
} from "@/lib/nutrition/meals/shared";
import { openMealName, storedNutrients } from "@/lib/nutrition/meals/write";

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

/** The live meals of one user in `[from, to)`, oldest first. */
export async function listMeals(
  db: Pick<PrismaClient, "mealEntry">,
  userId: string,
  from: Date,
  to: Date,
): Promise<MealEntryDTO[]> {
  const rows = await db.mealEntry.findMany({
    where: {
      userId,
      deletedAt: null,
      occurredAt: { gte: from, lt: to },
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: MEAL_DTO_SELECT,
    take: 2000,
  });
  return rows.map(toMealDTO);
}
