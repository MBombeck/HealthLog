/**
 * Meals from a Health Connect export (#1116): every `NutritionRecord` row as
 * a meal entry, keyed `hc:<uuid>`, through the one meal write path. Records of
 * an app the account receives directly are left out, as everywhere. Answers
 * how many meals it wrote new or changed, and the local days of every stored
 * meal, whose nutrient day totals the caller derives from the meals
 * (`@/lib/nutrition/meals/day-totals`), the same way the Android sync does.
 * A meal deleted in HealthLog comes back with the file, as its readings and
 * workouts do.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { writeMeals, type MealWriteEntry } from "@/lib/nutrition/meals/write";
import { ownValue } from "@/lib/own-key";
import { userDayKey } from "@/lib/tz/format";

import {
  MEAL_NUTRITION_COLUMNS,
  hcExternalId,
  hcMealNutrients,
  hcMealType,
} from "./mapper";
import { hcInt, hcNumber, hcUuid, type HealthConnectDb } from "./reader";

export interface HealthConnectMealImport {
  hc: HealthConnectDb;
  prisma: PrismaClient;
  userId: string;
  /** Counts the record and answers whether its app is imported. */
  admit: (appId: number | null) => boolean;
  timezone: string;
  /** The package of an app row, as the export's app table names it. */
  appPackage: (appId: number) => string | null;
  batchSize: number;
  skip: (reason: string) => void;
  progress: () => Promise<void>;
}

export async function importHealthConnectMeals(
  run: HealthConnectMealImport,
): Promise<{ written: number; days: Set<string> }> {
  let written = 0;
  const days = new Set<string>();
  const { hc } = run;
  if (
    !hc.usable("nutrition_record_table", ["uuid", "app_info_id", "start_time"])
  ) {
    return { written, days };
  }
  const cols = hc.columns("nutrition_record_table")!;
  const wanted = [
    ...new Set(
      Object.values(MEAL_NUTRITION_COLUMNS)
        .map((d) => d?.column)
        .filter((c): c is string => !!c && cols.has(c)),
    ),
  ];
  const extra = ["end_time", "meal_type", "meal_name"].filter((c) =>
    cols.has(c),
  );
  const select = ["uuid", "app_info_id", "start_time", ...extra, ...wanted]
    .map((c) => `"${c}"`)
    .join(", ");

  let pending: MealWriteEntry[] = [];
  const flush = async () => {
    if (pending.length === 0) return;
    const results = await writeMeals(
      run.prisma,
      run.userId,
      MEAL_SOURCE.HEALTH_CONNECT,
      pending,
      { origin: "file-import" },
    );
    const batch = pending;
    pending = [];
    results.forEach((r, i) => {
      // Every stored meal's day, an unchanged one included: a re-import
      // then repairs a total an earlier run could not write.
      if (r.status !== "skipped") {
        days.add(userDayKey(batch[i]!.occurredAt, run.timezone));
      }
      if (r.status === "inserted" || r.status === "updated") {
        written++;
        if (r.status === "updated" && r.previousOccurredAt) {
          days.add(userDayKey(r.previousOccurredAt, run.timezone));
        }
      } else if (r.status === "skipped") {
        run.skip(r.reason);
      }
    });
    await run.progress();
  };

  for await (const batch of hc.batches(
    `SELECT ${select} FROM nutrition_record_table ORDER BY start_time`,
  )) {
    for (const row of batch) {
      const app = hcInt(row.app_info_id);
      if (!run.admit(app)) continue;
      const uuid = hcUuid(row.uuid);
      const start = hcInt(row.start_time);
      if (!uuid || start === null) {
        run.skip("unreadable_record");
        continue;
      }
      const end = hcInt(row.end_time);
      const name = row.meal_name;
      pending.push({
        externalId: hcExternalId(uuid),
        occurredAt: new Date(start),
        endedAt: end !== null && end > start ? new Date(end) : null,
        name: typeof name === "string" ? name : null,
        mealType: hcMealType(hcInt(row.meal_type)),
        sourceApp: app === null ? null : run.appPackage(app),
        nutrients: hcMealNutrients((c) => hcNumber(ownValue(row, c))),
      });
      if (pending.length >= run.batchSize) await flush();
    }
  }
  await flush();
  return { written, days };
}
