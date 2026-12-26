/**
 * A pack nobody said the contents of (#2278). A cream dosed in applications is
 * recorded as a pack and no more, and the row holds 0 of 0. While such a pack
 * is not used up, what is left of the medication is unknown: no stock figure,
 * no days and no notice, also once its dose counts again, until somebody
 * enters what the pack holds.
 */
import type { Prisma } from "@/generated/prisma/client";

export const UNKNOWN_CONTENTS_WHERE = {
  state: { in: ["ACTIVE", "IN_USE"] },
  unitsTotal: 0,
} satisfies Prisma.MedicationInventoryItemWhereInput;

export function hasUnknownContents(item: {
  state: string;
  unitsTotal: unknown;
}): boolean {
  return (
    (item.state === "ACTIVE" || item.state === "IN_USE") &&
    Number(item.unitsTotal) === 0
  );
}

/**
 * The medications whose stock is a figure: some pack recorded, and none in use
 * of unknown contents. Takes the packs grouped by medication and state.
 */
export function medicationsWithKnownStock(
  groups: ReadonlyArray<{
    medicationId: string;
    state: string;
    _min: { unitsTotal: unknown };
  }>,
): Set<string> {
  const ids = new Set(groups.map((group) => group.medicationId));
  for (const { medicationId, state, _min } of groups) {
    if (hasUnknownContents({ state, unitsTotal: _min.unitsTotal })) {
      ids.delete(medicationId);
    }
  }
  return ids;
}

/** A pack's counts after somebody says how many units are left in it. */
export function correctedUnits(
  stored: { unitsTotal: number; unitsRemaining: number },
  said: number,
  unmeasured: boolean,
): { unitsTotal: number; unitsRemaining: number } {
  if (unmeasured && said > 0) {
    // Applications do not count, so a number says no more than "not empty".
    // An emptied pack is a full one again: taken at its word, a "1" would
    // announce low stock the day the dose names an amount.
    return stored.unitsRemaining > 0
      ? stored
      : { ...stored, unitsRemaining: stored.unitsTotal };
  }
  if (stored.unitsTotal > 0) {
    return {
      unitsTotal: stored.unitsTotal,
      unitsRemaining: Math.min(said, stored.unitsTotal),
    };
  }
  return unmeasured ? stored : { unitsTotal: said, unitsRemaining: said };
}
