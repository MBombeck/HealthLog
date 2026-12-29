/**
 * What one taken dose draws from the packs on hand. Pure; the consumption
 * hooks (`consumption.ts`) write the result, the backfill preview shows it.
 *
 * A pack counts for the doses of the day it was registered and later. The
 * number on it is what was there when the person entered it, so a dose of an
 * earlier day (a history read from Apple Health, a file import, a range logged
 * after the fact) is not in that number and must not come off it, nor open a
 * pen before it was there. The line is the pack's own `createdAt`: a
 * medication is always there before its packs, so its creation date can add
 * nothing. It is the local calendar day, not the instant, because dose times
 * are entered to the minute and often later the same day: the injection
 * logged right after its new pen was entered belongs to that pen.
 */
import type { MedicationInventoryItem } from "@/generated/prisma/client";
import { userDayKey } from "@/lib/tz/format";
import { computeExpiresAt, computeInventoryState } from "./state-machine";

/** An inventory row with its unit counts as numbers. */
export type StockItem = Omit<
  MedicationInventoryItem,
  "unitsTotal" | "unitsRemaining"
> & { unitsTotal: number; unitsRemaining: number };

/** One consumed slice of the stamp: `units` taken from `itemId`. */
export interface InventoryConsumptionEntry {
  itemId: string;
  units: number;
}

/** Whether the pack was registered by the day of the dose. */
export function packCountsForDose(
  pack: { createdAt: Date },
  takenAt: Date,
  timeZone: string,
): boolean {
  return userDayKey(takenAt, timeZone) >= userDayKey(pack.createdAt, timeZone);
}

/**
 * Draw one dose from `items`, which arrive in consumption order and are
 * updated in place. Spills across packs and stops at zero: what the packs of
 * that day cannot cover is not owed to anyone. State derives at the wall
 * clock, not the dose: a pen opened by a dose of weeks ago may already have
 * run out its in-use window.
 */
export function drawDose(
  items: readonly StockItem[],
  dose: { takenAt: Date; units: number; timeZone: string; nowMs: number },
): { stamp: InventoryConsumptionEntry[]; opened: number } {
  const stamp: InventoryConsumptionEntry[] = [];
  let owed = dose.units;
  let opened = 0;
  for (const item of items) {
    if (owed <= 0) break;
    if (item.unitsRemaining <= 0) continue;
    if (item.state !== "IN_USE" && item.state !== "ACTIVE") continue;
    if (!packCountsForDose(item, dose.takenAt, dose.timeZone)) continue;

    const take = Math.min(owed, item.unitsRemaining);
    if (item.firstUseAt === null) opened += 1;
    item.unitsRemaining -= take;
    item.firstUseAt ??= dose.takenAt;
    item.expiresAt = computeExpiresAt(
      item.firstUseAt,
      item.printedExpiry,
      item.containerType,
    );
    item.state = computeInventoryState(item, dose.nowMs);
    stamp.push({ itemId: item.id, units: take });
    owed -= take;
  }
  return { stamp, opened };
}
