/**
 * The water totals of one batch, beside `batch.ts`: weighed against the other
 * phones of the account, then written as the day's Health Connect `water`.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { hcHydrationMl } from "@/lib/import/health-connect/mapper";
import { isModuleEnabled } from "@/lib/modules/gate";
import { NUTRIENT_CATALOG } from "@/lib/nutrients/catalog";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { writeHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";

import type { BatchRun } from "./batch";
import { settlePhoneFigures, type SendingPhone } from "./phone-figures";

/** Rows per write statement batch, as the batch's other writes. */
const WRITE_BATCH = 500;

/** A `HYDRATION_VOLUME_TOTAL` as the phone sent it. */
export interface SentWaterDay {
  index: number;
  dayKey: string;
  litres: number;
  computedAt?: Date;
}

/**
 * Hydration day totals onto the day's Health Connect `water` row, through the
 * one Health Connect day-total write the meal totals and the export import
 * use (`writeHealthConnectDayTotals`). Health Connect's own aggregate already
 * applied its app priority; the read-time fold (`foldNutrientDay`) weighs the
 * row against the other sources. Behind the opt-in nutrients module, as every
 * nutrient ingest. Of several phones on the account the largest total stands,
 * so one phone's 0 takes back its own water only (`batch-water.ts`). A failed
 * write throws, so the batch fails and the phone sends it again.
 */
export async function writeHydration(
  run: BatchRun,
  days: readonly SentWaterDay[],
): Promise<void> {
  if (days.length === 0) return;
  if (!(await isModuleEnabled(run.input.userId, "nutrients"))) {
    for (const { index } of days) {
      run.results.push({
        kind: "aggregate",
        index,
        status: "skipped",
        reason: "nutrients_module_off",
      });
    }
    return;
  }
  let wrote = false;
  for (let at = 0; at < days.length; at += WRITE_BATCH) {
    const { chunk, stale } = await settleWaterDays(
      run.prisma,
      run.input.userId,
      run.input.phone,
      days.slice(at, at + WRITE_BATCH).map((d) => ({
        index: d.index,
        day: d.dayKey,
        amount: hcHydrationMl(d.litres),
        ...(d.computedAt && { computedAt: d.computedAt }),
      })),
    );
    for (const index of stale) {
      run.results.push({
        kind: "aggregate",
        index,
        status: "skipped",
        reason: "stale",
      });
    }
    const outcomes = await writeHealthConnectDayTotals(
      run.prisma,
      run.input.userId,
      chunk.map((d) => ({
        day: d.day,
        code: "water",
        amount: d.amount,
        origin: null,
      })),
      { zeroRemoves: true },
    );
    chunk.forEach((d, i) => {
      const o = outcomes[i]!;
      run.results.push({ kind: "aggregate", index: d.index, ...o });
      if (o.status === "inserted" || o.status === "updated") wrote = true;
    });
  }
  if (wrote) invalidateUserHealthContext(run.input.userId);
}

interface WaterDay {
  index: number;
  day: string;
  /** In ml. */
  amount: number;
  computedAt?: Date;
}

/**
 * What each day reads over all the account's phones: the largest total. One
 * above the plausible daily maximum passes through as sent, for the day-total
 * write to refuse, and is not kept.
 */
async function settleWaterDays(
  prisma: PrismaClient,
  userId: string,
  phone: SendingPhone,
  days: readonly WaterDay[],
): Promise<{ chunk: WaterDay[]; stale: number[] }> {
  const max = NUTRIENT_CATALOG.water.plausibleDailyMax;
  const taken = days.filter((d) => d.amount >= 0 && d.amount <= max);
  const stored = new Map(
    (
      await prisma.nutrientIntakeDay.findMany({
        where: {
          userId,
          nutrient: "water",
          source: NUTRIENT_SOURCE.HEALTH_CONNECT,
          day: { in: taken.map((d) => d.day) },
        },
        select: { day: true, amount: true, updatedAt: true },
      })
    ).map((r) => [r.day, { value: r.amount, updatedAt: r.updatedAt }]),
  );
  const settled = await settlePhoneFigures(
    prisma,
    userId,
    phone,
    "water",
    taken.map((d) => ({
      slot: d.day,
      value: d.amount,
      ...(d.computedAt && { computedAt: d.computedAt }),
    })),
    stored,
  );
  const stale: number[] = [];
  const chunk: WaterDay[] = days.filter((d) => !taken.includes(d));
  taken.forEach((d, i) => {
    if (settled[i]!.stale) stale.push(d.index);
    else chunk.push({ ...d, amount: settled[i]!.value });
  });
  return { chunk, stale };
}
