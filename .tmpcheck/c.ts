import { MEAL_NUTRITION_COLUMNS } from "@/lib/import/health-connect/mapper";
import { SYNCABLE_NUTRIENT_CODES, NUTRIENT_CATALOG } from "@/lib/nutrients/catalog";
const s = new Set<string>(SYNCABLE_NUTRIENT_CODES);
for (const [code, d] of Object.entries(MEAL_NUTRITION_COLUMNS)) {
  console.log(code, d!.column, s.has(code) ? "ok" : "NOT-SYNCABLE", (NUTRIENT_CATALOG as any)[code]?.plausibleDailyMax, (NUTRIENT_CATALOG as any)[code]?.unit);
}
