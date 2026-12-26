/**
 * The water totals of one batch, beside `batch.ts`: weighed against the other
 * phones of the account, then written as the day's Health Connect `water`.
 */
import type { Prisma } from "@/generated/prisma/client";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { hcHydrationMl } from "@/lib/import/health-connect/mapper";
import { importValue } from "@/lib/integrations/import-value";
import {
  storedReplaces,
  type DayTotalRefusal,
  type ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";
import { isModuleEnabled } from "@/lib/modules/gate";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { NUTRIENT_CATALOG } from "@/lib/nutrients/catalog";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { writeHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";

import type { BatchRun } from "./batch";
import {
  settlePhoneFigures,
  type SendingPhone,
  type SettledFigures,
} from "./phone-figures";

/** Rows per write statement batch, as the batch's other writes. */
const WRITE_BATCH = 500;

/** A `HYDRATION_VOLUME_TOTAL` as the phone sent it. */
export interface SentWaterDay {
  index: number;
  dayKey: string;
  litres: number;
  computedAt?: Date;
  /** The total this phone last sent for the day, in ml. */
  replaces?: ReplacedTotal;
}

/**
 * Hydration day totals onto the day's Health Connect `water` row, through the
 * one Health Connect day-total write the meal totals and the export import
 * use (`writeHealthConnectDayTotals`). Health Connect's own aggregate already
 * applied its app priority; the read-time fold (`foldNutrientDay`) weighs the
 * row against the other sources. Behind the opt-in nutrients module, as every
 * nutrient ingest. Of several phones on the account the largest total stands,
 * so one phone's 0 takes back its own water only (`phone-figures.ts`). Weighing
 * and writing are one transaction under the account's measurement lock. A
 * failed write throws, so the batch fails and the phone sends it again.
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
  const { userId, phone } = run.input;
  for (let at = 0; at < days.length; at += WRITE_BATCH) {
    const chunk = days.slice(at, at + WRITE_BATCH).map(waterDay);
    const results = await underMeasurementLock(
      run.prisma,
      userId,
      async (tx) => {
        const { taken, refused, keep } = await settleWaterDays(
          tx,
          userId,
          phone,
          chunk,
        );
        const outcomes = await writeHealthConnectDayTotals(
          tx,
          userId,
          taken.map(({ day, amount, computedAt }) => ({
            day,
            code: "water",
            amount,
            computedAt,
            origin: null,
          })),
          { zeroRemoves: true },
        );
        await keep(
          new Set(
            taken.flatMap(({ day }, i) => {
              const o = outcomes[i]!;
              return o.status === "skipped" && o.reason === UNWRITABLE_REASON
                ? day
                : [];
            }),
          ),
        );
        return [
          ...refused,
          ...taken.map((d, i) => ({ index: d.index, ...outcomes[i]! })),
        ];
      },
    );
    for (const result of results) {
      run.results.push({ kind: "aggregate", ...result });
      wrote ||= result.status === "inserted" || result.status === "updated";
    }
  }
  if (wrote) invalidateUserHealthContext(userId);
}

interface WaterDay {
  index: number;
  day: string;
  /** In ml, as the row stores it. */
  amount: number;
  computedAt?: Date;
  replaces?: ReplacedTotal;
}

const storedMl = (ml: number) => importValue(ml, 3);

const waterDay = (d: SentWaterDay): WaterDay => ({
  index: d.index,
  day: d.dayKey,
  amount: storedMl(hcHydrationMl(d.litres)),
  ...(d.computedAt && { computedAt: d.computedAt }),
  replaces: storedReplaces(d.replaces, storedMl),
});

/**
 * What each day reads over all the account's phones: the largest total. One
 * above the plausible daily maximum passes through as sent, for the day-total
 * write to refuse, and is not kept.
 */
async function settleWaterDays(
  tx: Prisma.TransactionClient,
  userId: string,
  phone: SendingPhone,
  days: readonly WaterDay[],
): Promise<{
  taken: WaterDay[];
  refused: Array<{ index: number; status: "skipped"; reason: DayTotalRefusal }>;
  keep: SettledFigures["keep"];
}> {
  const max = NUTRIENT_CATALOG.water.plausibleDailyMax;
  const plausible = days.filter((d) => d.amount >= 0 && d.amount <= max);
  const rows = await tx.nutrientIntakeDay.findMany({
    where: {
      userId,
      nutrient: "water",
      source: NUTRIENT_SOURCE.HEALTH_CONNECT,
      day: { in: plausible.map((d) => d.day) },
    },
    select: { day: true, amount: true, computedAt: true },
  });
  const { figures, keep } = await settlePhoneFigures(
    tx,
    userId,
    phone,
    "water",
    plausible.map(({ day, amount, computedAt, replaces }) => ({
      slot: day,
      value: amount,
      ...(computedAt && { computedAt }),
      replaces,
    })),
    new Map(
      rows.map((r) => [
        r.day,
        { total: r.amount, computedAt: r.computedAt, live: true },
      ]),
    ),
  );
  const taken = days.filter((d) => !plausible.includes(d));
  const refused: Array<{
    index: number;
    status: "skipped";
    reason: DayTotalRefusal;
  }> = [];
  plausible.forEach((d, i) => {
    const { refusal, value, computedAt } = figures[i]!;
    if (refusal) {
      refused.push({ index: d.index, status: "skipped", reason: refusal });
    } else {
      taken.push({
        index: d.index,
        day: d.day,
        amount: value,
        ...(computedAt && { computedAt }),
      });
    }
  });
  return { taken, refused, keep };
}
