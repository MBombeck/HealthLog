/**
 * Meals from a Health Connect export (#1116): every `NutritionRecord` row as
 * a meal entry, keyed `hc:<uuid>`, through the one meal write path. Records of
 * an app the account receives directly are left out, as everywhere. The
 * nutrient day totals are derived from the meals, as in the Android sync, and
 * in the transaction that writes them: an import that breaks off leaves no day
 * without its total, and the next one finds the same meals to change.
 * A meal deleted in HealthLog comes back with the file, as its readings and
 * workouts do.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  refreshHealthConnectDayTotals,
  type AppRank,
} from "@/lib/nutrition/meals/day-totals";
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

/**
 * Meals per transaction. Their days are added up in it, under the account's
 * write lock, which a phone's sync waits for: up to twice as many days when
 * every meal moved.
 */
const MEALS_PER_WRITE = 100;

export interface HealthConnectMealImport {
  hc: HealthConnectDb;
  prisma: PrismaClient;
  userId: string;
  /** Counts the record and answers whether its app is imported. */
  admit: (appId: number | null) => boolean;
  timezone: string;
  /** The package of an app row, as the export's app table names it. */
  appPackage: (appId: number) => string | null;
  /** Which app a day counts when several wrote meals for it. */
  appRank: AppRank;
  skip: (reason: string) => void;
  progress: () => Promise<void>;
}

/** Answers how many meals and day totals it wrote new or changed. */
export async function importHealthConnectMeals(
  run: HealthConnectMealImport,
): Promise<number> {
  let written = 0;
  const { hc } = run;
  if (
    !hc.usable("nutrition_record_table", ["uuid", "app_info_id", "start_time"])
  ) {
    return written;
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
    const batch = pending;
    pending = [];
    let totals = 0;
    const results = await writeMeals(
      run.prisma,
      run.userId,
      MEAL_SOURCE.HEALTH_CONNECT,
      batch,
      {
        origin: "file-import",
        onFailure: "throw",
        alongside: async (tx, stored) => {
          const days = new Set<string>();
          stored.forEach((r, i) => {
            if (r.status === "skipped") return;
            // Every stored meal's day, an unchanged one included: a re-import
            // then repairs a total an earlier version left behind.
            days.add(userDayKey(batch[i]!.occurredAt, run.timezone));
            if (r.status === "updated" && r.previousOccurredAt) {
              days.add(userDayKey(r.previousOccurredAt, run.timezone));
            }
          });
          totals = await refreshHealthConnectDayTotals(
            tx,
            run.userId,
            run.timezone,
            days,
            { appRank: run.appRank },
          );
        },
      },
    );
    written += totals;
    for (const r of results) {
      if (r.status === "inserted" || r.status === "updated") written++;
      else if (r.status === "skipped") run.skip(r.reason);
    }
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
      if (pending.length >= MEALS_PER_WRITE) await flush();
    }
  }
  await flush();
  return written;
}
