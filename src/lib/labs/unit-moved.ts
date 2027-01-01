/**
 * A number that names no unit, after its marker was given another one.
 *
 * A client that does not say which unit a number is in means the one it last
 * saw: an app with the marker cached, an entry that waited in a phone's
 * offline queue. For a month after a unit change that may be the old unit, and
 * nothing on the number tells. Taken as the new one it would be stored wrong by
 * the whole factor between them, so a new reading is stored without a unit
 * instead (`unitToStore`): every reader shows it bare, leaves it out of the
 * marker's series and does not judge it, until the person names the unit. An
 * edit of a stored number is refused instead, since the stored one is right
 * (`reading-edit.ts`, `marker-edit-numbers.ts`).
 *
 * Every path that writes a reading takes its unit from here;
 * `lab-reading-marker-scale-guard.test.ts` holds new ones to it.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { censoredBound } from "./reading-keys";
import { unitForStorage } from "./serialise";

/** The refusal as an app shows it, verbatim (409 `biomarkers.unit.moved`). */
export const UNIT_MOVED_MESSAGE =
  "The unit of this marker has changed. Reload it, then enter the number again in the new unit.";

const UNIT_MOVED_WINDOW_MS = 30 * 86_400_000;

/** Whether a number without a unit may still be in the marker's former one. */
export function unitMovedRecently(
  unitChangedAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  return (
    unitChangedAt != null &&
    now.getTime() - unitChangedAt.getTime() < UNIT_MOVED_WINDOW_MS
  );
}

/**
 * The unit a new reading is stored under: its marker's, the one a bound
 * ("<0.5") was printed in, or none for a number or bound that names no unit
 * shortly after the marker's changed. The date is read here rather than taken
 * from the caller's marker, which an import may have read minutes ago.
 */
export async function unitToStore(
  client: Pick<PrismaClient, "biomarker">,
  reading: {
    valueText?: string | null;
    unit?: string | null;
  },
  marker: { id: string; unit: string },
): Promise<string> {
  const bound = reading.valueText ? censoredBound(reading.valueText) : null;
  const unstated =
    !reading.unit?.trim() &&
    (!reading.valueText || (bound !== null && bound.unit === null));
  if (unstated && marker.unit.trim() !== "") {
    const row = await client.biomarker.findUnique({
      where: { id: marker.id },
      select: { unitChangedAt: true },
    });
    if (unitMovedRecently(row?.unitChangedAt)) return "";
  }
  return unitForStorage(reading.valueText, reading.unit, marker);
}

/**
 * Called before `marker` is dated for the first time. Until then a text result
 * stored without a unit was read in the marker's; from then on that is how one
 * looks whose unit nobody knows (`unitIsMissing`), so the older ones get the
 * unit they were read in.
 */
export async function nameFormerTextUnit(
  tx: Prisma.TransactionClient,
  userId: string,
  marker: { id: string; unit: string; unitChangedAt: Date | null },
): Promise<void> {
  if (marker.unitChangedAt !== null || marker.unit.trim() === "") return;
  await tx.labResult.updateMany({
    where: { userId, biomarkerId: marker.id, value: null, unit: "" },
    data: { unit: marker.unit },
  });
}
