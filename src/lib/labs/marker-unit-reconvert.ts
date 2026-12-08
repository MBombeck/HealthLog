/**
 * Readings already stored follow a marker's units when the set changes.
 *
 * A factor is the person's statement of what one printed unit is in the
 * marker's unit. When it is added or corrected, every reading of the marker
 * that was printed in that unit is written again with it: the value as
 * printed (`sourceValue`) times the factor, the report's own window moved by
 * the same step. A reading stored as printed under a unit that is not the
 * marker's (from before every reading was converted on write) is converted
 * the same way and keeps what it printed beside it. Charts, trends, the
 * doctor report, the Coach and the exports then all read one number, and a
 * factor off by a thousand is put right by correcting it once.
 *
 * A unit taken out of the set leaves its readings as they are: the factor
 * they were converted with is gone, and the printed value is still on each.
 */
import type { Prisma } from "@/generated/prisma/client";

import {
  markerUnitFor,
  type MarkerUnitFactor,
} from "./unit-conversion/convert";
import { sameLabUnit } from "./unit-normalise";

/** The stored columns a reconversion reads. */
export interface StoredReading {
  value: number | null;
  unit: string;
  sourceValue: number | null;
  sourceUnit: string | null;
  sourceReferenceLow: number | null;
  sourceReferenceHigh: number | null;
}

export type ReconvertedReading = {
  value: number;
  sourceReferenceLow: number | null;
  sourceReferenceHigh: number | null;
  unit?: string;
  sourceValue?: number;
  sourceUnit?: string;
};

function scaled(bound: number | null, factor: number): number | null {
  return bound === null ? null : bound * factor;
}

/** A stored bound back in the unit the report printed, to twelve digits. */
function printedBound(
  bound: number | null,
  ratio: number | null,
): number | null {
  if (bound === null || ratio === null) return null;
  return Number((bound / ratio).toPrecision(12));
}

function same(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.abs(b) * 1e-12;
}

/** What a stored reading becomes under `units`, or null when it stays. */
export function reconvertedReading(
  row: StoredReading,
  markerUnit: string,
  units: readonly MarkerUnitFactor[],
): ReconvertedReading | null {
  if (row.value === null) return null;
  if (row.sourceUnit !== null && row.sourceValue !== null) {
    if (!sameLabUnit(row.unit, markerUnit)) return null;
    const own = markerUnitFor(units, row.sourceUnit);
    if (!own) return null;
    const value = row.sourceValue * own.factor;
    if (!Number.isFinite(value) || same(value, row.value)) return null;
    // The stored window moved with the old conversion: back to what the
    // report printed, then forward with the new factor. Without a ratio to
    // go back by (a printed zero) it stays.
    const ratio =
      row.sourceValue !== 0 && row.value !== 0
        ? row.value / row.sourceValue
        : null;
    const window = (bound: number | null) =>
      ratio === null ? bound : scaled(printedBound(bound, ratio), own.factor);
    return {
      value,
      sourceReferenceLow: window(row.sourceReferenceLow),
      sourceReferenceHigh: window(row.sourceReferenceHigh),
    };
  }
  if (sameLabUnit(row.unit, markerUnit)) return null;
  const own = markerUnitFor(units, row.unit);
  if (!own) return null;
  const value = row.value * own.factor;
  if (!Number.isFinite(value)) return null;
  return {
    value,
    unit: markerUnit,
    sourceValue: row.value,
    sourceUnit: row.unit.trim(),
    sourceReferenceLow: scaled(row.sourceReferenceLow, own.factor),
    sourceReferenceHigh: scaled(row.sourceReferenceHigh, own.factor),
  };
}

/**
 * Write the marker's stored readings again under its units; returns how many
 * changed. Runs inside the edit's transaction, after the set is stored.
 *
 * Each write is conditioned on the row still holding what was read. An edit
 * of a reading that lands between the read and the write (a corrected value
 * clears `sourceValue`) would otherwise be overwritten with the old printed
 * value times the factor, and the person's number would be gone. Postgres
 * re-checks the condition against the newest committed row once a concurrent
 * writer's lock is released, so a reading changed in the meantime is left
 * as that edit wrote it.
 */
export async function reconvertMarkerReadings(
  tx: Prisma.TransactionClient,
  userId: string,
  marker: { id: string; unit: string },
  units: readonly MarkerUnitFactor[],
): Promise<number> {
  if (units.length === 0) return 0;
  const rows = await tx.labResult.findMany({
    where: {
      userId,
      biomarkerId: marker.id,
      deletedAt: null,
      value: { not: null },
    },
    select: {
      id: true,
      value: true,
      unit: true,
      sourceValue: true,
      sourceUnit: true,
      sourceReferenceLow: true,
      sourceReferenceHigh: true,
    },
  });
  let changed = 0;
  for (const row of rows) {
    const next = reconvertedReading(row, marker.unit, units);
    if (!next) continue;
    const { count } = await tx.labResult.updateMany({
      where: {
        id: row.id,
        userId,
        biomarkerId: marker.id,
        deletedAt: null,
        value: row.value,
        unit: row.unit,
        sourceValue: row.sourceValue,
        sourceUnit: row.sourceUnit,
        sourceReferenceLow: row.sourceReferenceLow,
        sourceReferenceHigh: row.sourceReferenceHigh,
      },
      data: next,
    });
    changed += count;
  }
  return changed;
}
