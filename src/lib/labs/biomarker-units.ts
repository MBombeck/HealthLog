/**
 * The further units a marker takes readings in, each with the factor the
 * person set into the marker's own unit (#1785).
 *
 * A lab that prints a blood count as "mil/mm3" means a number the tables
 * cannot pin down ("mil" is a thousand on some reports and a million on
 * others), so the person who reads the report says what it means: one
 * "mil/mm3" is so many of the marker's unit. A reading that arrives in that
 * unit is then stored converted, with what the report printed kept beside it
 * (`LabResult.sourceValue` / `sourceUnit`), exactly as a conversion from the
 * tables is (`readingInMarkerUnit`). Readings already stored in a unit are
 * written again when its factor is added or corrected
 * (`marker-unit-reconvert.ts`).
 *
 * The set is edited as a whole, like the aliases: what a `PUT` lists stays or
 * is added, what it does not list is removed.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { markerHasNoUnit } from "./dimensionless";
import type { MarkerUnitFactor } from "./unit-conversion/convert";
import { normaliseLabUnit, sameLabUnit } from "./unit-normalise";

/** Most units a marker can take beside its own. */
export const MARKER_UNIT_LIMIT = 10;

/** Why a set of marker units cannot be stored. */
export type MarkerUnitRefusal =
  /** The marker has no unit of its own for a factor to point into. */
  | "marker_unit_unset"
  /** A listed unit is the marker's own unit, spelling aside. */
  | "same_as_marker_unit"
  /** Two listed units are the same unit, spelling aside. */
  | "duplicate";

/** The set as it will be stored, or why it cannot be. */
export function checkMarkerUnits(
  markerUnit: string,
  units: readonly MarkerUnitFactor[],
):
  | { ok: true; units: MarkerUnitFactor[] }
  | { ok: false; reason: MarkerUnitRefusal; unit?: string } {
  if (units.length === 0) return { ok: true, units: [] };
  if (markerHasNoUnit(markerUnit)) {
    return { ok: false, reason: "marker_unit_unset" };
  }
  const seen = new Set<string>();
  const out: MarkerUnitFactor[] = [];
  for (const entry of units) {
    const unit = entry.unit.trim();
    if (sameLabUnit(unit, markerUnit)) {
      return { ok: false, reason: "same_as_marker_unit", unit };
    }
    const key = normaliseLabUnit(unit);
    if (seen.has(key)) return { ok: false, reason: "duplicate", unit };
    seen.add(key);
    out.push({ unit, factor: entry.factor });
  }
  return { ok: true, units: out };
}

/** Each marker's units, oldest first; a marker without any is absent. */
export async function unitsByMarker(
  client: Pick<PrismaClient, "biomarkerUnit">,
  userId: string,
  biomarkerIds: readonly string[],
): Promise<Map<string, MarkerUnitFactor[]>> {
  const out = new Map<string, MarkerUnitFactor[]>();
  if (biomarkerIds.length === 0) return out;
  const rows = await client.biomarkerUnit.findMany({
    where: { userId, biomarkerId: { in: [...biomarkerIds] } },
    select: { biomarkerId: true, unit: true, factor: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  for (const row of rows) {
    const list = out.get(row.biomarkerId) ?? [];
    list.push({ unit: row.unit, factor: row.factor });
    out.set(row.biomarkerId, list);
  }
  return out;
}

/**
 * `rows` with the person's own units on the marker of every reading that is
 * stored in another unit than its marker's, for `resolveLabReading` to convert
 * by. Every write stores a reading in its marker's unit, so most accounts have
 * no such row and nothing is read for them.
 */
export async function withMarkerUnits<
  R extends {
    value: number | null;
    unit: string;
    biomarker: { id: string; unit: string } | null;
  },
>(
  client: Pick<PrismaClient, "biomarkerUnit">,
  userId: string,
  rows: R[],
): Promise<R[]> {
  const ids = new Set(
    rows.flatMap((r) =>
      r.biomarker && r.value !== null && !sameLabUnit(r.unit, r.biomarker.unit)
        ? [r.biomarker.id]
        : [],
    ),
  );
  if (ids.size === 0) return rows;
  const units = await unitsByMarker(client, userId, [...ids]);
  return rows.map((r) => {
    const own = r.biomarker && units.get(r.biomarker.id);
    return own ? { ...r, biomarker: { ...r.biomarker, units: own } } : r;
  });
}

/** One marker's units, oldest first; empty when it has none. */
export async function unitsOf(
  client: Pick<PrismaClient, "biomarkerUnit">,
  userId: string,
  biomarkerId: string,
): Promise<MarkerUnitFactor[]> {
  return (
    (await unitsByMarker(client, userId, [biomarkerId])).get(biomarkerId) ?? []
  );
}

/**
 * Hold the marker's row for the rest of the transaction. Two edits of the
 * same set then run one after the other: without it, both remove what the
 * other does not list before either adds its own, and the stored set is the
 * union of the two, which neither edit sent. Call it first in the edit's
 * transaction, before the set is read or replaced. Returns the unit the marker
 * has now: an edit planned against another one must not be written.
 */
export async function lockMarker(
  tx: Prisma.TransactionClient,
  userId: string,
  biomarkerId: string,
): Promise<string | undefined> {
  const rows = await tx.$queryRaw<
    { unit: string }[]
  >`SELECT unit FROM biomarkers WHERE id = ${biomarkerId} AND user_id = ${userId} FOR UPDATE`;
  return rows[0]?.unit;
}

/**
 * Hold several markers' rows, in one order whoever asks, so two transactions
 * that need the same markers wait for each other instead of deadlocking.
 */
export async function lockMarkers(
  tx: Prisma.TransactionClient,
  userId: string,
  biomarkerIds: readonly string[],
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM biomarkers WHERE id = ANY(${[...biomarkerIds]}) AND user_id = ${userId} ORDER BY id FOR UPDATE`;
}

/**
 * Store `units` as the marker's whole set. A unit already held keeps its row
 * (and its age) and takes the new factor; one no longer listed goes. Called
 * inside the edit's transaction, after `lockMarker` and `checkMarkerUnits`.
 */
export async function replaceMarkerUnits(
  tx: Prisma.TransactionClient,
  userId: string,
  biomarkerId: string,
  units: readonly MarkerUnitFactor[],
): Promise<void> {
  const keys = units.map((u) => normaliseLabUnit(u.unit));
  await tx.biomarkerUnit.deleteMany({
    where: { userId, biomarkerId, unitNormalised: { notIn: keys } },
  });
  for (const [i, entry] of units.entries()) {
    const unitNormalised = keys[i]!;
    await tx.biomarkerUnit.upsert({
      where: { biomarkerId_unitNormalised: { biomarkerId, unitNormalised } },
      create: {
        userId,
        biomarkerId,
        unit: entry.unit,
        unitNormalised,
        factor: entry.factor,
      },
      update: { unit: entry.unit, factor: entry.factor },
    });
  }
}
