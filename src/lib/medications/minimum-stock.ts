/**
 * #2248: the minimum stock a person sets for one medication, in whole doses
 * (`Medication.minimumStockDoses`). A painkiller or a migraine tablet taken
 * as needed has no runway in days, and how many doses are too few only the
 * person knows.
 *
 * Fewer doses left than the minimum is low, exactly the minimum is enough.
 * The notice on the card, in the supply view and in the apps reads
 * {@link readsBelowMinimumStock} and stands until the stock is back; the
 * daily pass (`medication-low-stock.ts`) sends one notification for it per
 * refill.
 */
import type { CourseStatus } from "@/lib/medications/course-window";
import { isMedicationActive } from "@/lib/medications/medication-active";

/** Same bounds as a pack: 1 to 1000. */
export const MINIMUM_STOCK_DOSES_MAX = 1000;

/** Null on either side is no answer: no minimum set, or no pack recorded. */
export function isBelowMinimumStock(
  minimumStockDoses: number | null | undefined,
  dosesRemaining: number | null | undefined,
): boolean {
  return (
    minimumStockDoses != null &&
    dosesRemaining != null &&
    dosesRemaining < minimumStockDoses
  );
}

/**
 * `belowMinimumStock` of a medication as the list and the detail publish it.
 * Only where a dose can still be taken from the stock, as in the daily pass:
 * not paused, course not ended, intake tracked.
 */
export function readsBelowMinimumStock(row: {
  active: boolean;
  pausedAt: Date | string | null;
  courseStatus?: CourseStatus | null;
  trackIntake: boolean;
  minimumStockDoses: number | null;
  stockDosesRemaining: number | null;
}): boolean {
  return (
    isMedicationActive(row) &&
    row.pausedAt === null &&
    row.trackIntake &&
    isBelowMinimumStock(row.minimumStockDoses, row.stockDosesRemaining)
  );
}
