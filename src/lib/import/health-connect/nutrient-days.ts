/**
 * Health Connect nutrient day totals onto `NutrientIntakeDay`, source
 * `HEALTH_CONNECT`: the one write the export import and the Android sync share
 * for hydration (and, in the export, the micronutrient sums).
 *
 * One row per day and nutrient. The row is Health Connect's whole-day figure;
 * how it adds up with other sources is the read-time fold's business
 * (`foldNutrientDay`: the largest day-total source counts, hand-entered water
 * and supplement doses add on top). A figure above the catalog's plausible
 * daily maximum is refused, never clamped.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { importValue } from "@/lib/integrations/import-value";
import { valuesMatch } from "@/lib/measurements/cross-source-merge";
import { NUTRIENT_CATALOG, type NutrientCode } from "@/lib/nutrients/catalog";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";

const SOURCE = NUTRIENT_SOURCE.HEALTH_CONNECT;

export interface HcNutrientDay {
  /** `YYYY-MM-DD`, the day in the account's zone. */
  day: string;
  code: NutrientCode;
  /** In the catalog's canonical unit; zero removes the day's row. */
  amount: number;
}

export type HcNutrientDayOutcome =
  | { status: "inserted" | "updated" | "unchanged" }
  | { status: "skipped"; reason: "out_of_range" };

/** Write one batch of day totals; one outcome per entry, in order. */
export async function writeHcNutrientDays(
  prisma: PrismaClient,
  userId: string,
  entries: readonly HcNutrientDay[],
): Promise<HcNutrientDayOutcome[]> {
  const outcomes: HcNutrientDayOutcome[] = new Array(entries.length);
  if (entries.length === 0) return outcomes;
  const existing = new Map(
    (
      await prisma.nutrientIntakeDay.findMany({
        where: {
          userId,
          source: SOURCE,
          OR: entries.map((e) => ({ day: e.day, nutrient: e.code })),
        },
        select: { day: true, nutrient: true, amount: true },
      })
    ).map((r) => [`${r.day}|${r.nutrient}`, r.amount]),
  );
  const fresh: Prisma.NutrientIntakeDayCreateManyInput[] = [];
  const freshIndex: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const amount = importValue(e.amount, 3);
    if (amount > NUTRIENT_CATALOG[e.code].plausibleDailyMax) {
      outcomes[i] = { status: "skipped", reason: "out_of_range" };
      continue;
    }
    const key = `${e.day}|${e.code}`;
    const prior = existing.get(key);
    const unique = {
      userId_day_nutrient_source: {
        userId,
        day: e.day,
        nutrient: e.code,
        source: SOURCE,
      },
    };
    if (amount <= 0) {
      // A day whose records were all deleted: the source no longer reports
      // anything for it.
      if (prior === undefined) {
        outcomes[i] = { status: "unchanged" };
      } else {
        await prisma.nutrientIntakeDay.deleteMany({
          where: { userId, day: e.day, nutrient: e.code, source: SOURCE },
        });
        existing.delete(key);
        outcomes[i] = { status: "updated" };
      }
      continue;
    }
    if (prior === undefined) {
      fresh.push({
        userId,
        day: e.day,
        nutrient: e.code,
        amount,
        unit: NUTRIENT_CATALOG[e.code].unit,
        source: SOURCE,
      });
      freshIndex.push(i);
      // A second entry for the same day in one batch updates the first.
      existing.set(key, amount);
    } else if (valuesMatch(prior, amount)) {
      outcomes[i] = { status: "unchanged" };
    } else {
      const pending = fresh.findIndex(
        (f) => f.day === e.day && f.nutrient === e.code,
      );
      if (pending >= 0) fresh[pending]!.amount = amount;
      else
        await prisma.nutrientIntakeDay.update({
          where: unique,
          data: { amount },
        });
      existing.set(key, amount);
      outcomes[i] = { status: "updated" };
    }
  }
  if (fresh.length > 0) {
    await prisma.nutrientIntakeDay.createMany({
      data: fresh,
      skipDuplicates: true,
    });
    for (const i of freshIndex) outcomes[i] = { status: "inserted" };
  }
  return outcomes;
}
