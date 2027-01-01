/**
 * A marker's unit changed together with every number filed under it (#1785).
 *
 * Converting is the same step a reading takes on its way in
 * (`convertLabValue`): by the factor the person gave the unit, else by the
 * registry. Nothing is guessed; a pair neither knows needs a factor from the
 * person, which then stays on the marker as the old unit's factor, so a
 * report that still prints the old unit is read by it.
 *
 * What a converted reading printed stays beside it (`sourceValue` /
 * `sourceUnit`), and a reading whose printed unit is the new one takes the
 * printed number back as it is. Changing the unit back therefore restores the
 * numbers digit by digit. Text results ("<0.5") are not touched: they keep the
 * unit they were stored under, and `resolveLabReading` shows them in it.
 */
import type { Prisma } from "@/generated/prisma/client";

import { MARKER_UNIT_LIMIT, unitsOf } from "./biomarker-units";
import {
  convertLabValue,
  markerUnitFor,
  type MarkerUnitFactor,
} from "./unit-conversion/convert";
import { sameLabUnit } from "./unit-normalise";

/** Longest unit `BiomarkerUnit` stores. */
const STORED_UNIT_MAX = 32;
/** Largest factor the marker editor takes. */
const FACTOR_MAX = 1e12;

export interface ChangingMarker {
  id: string;
  unit: string;
  lowerBound: number | null;
  upperBound: number | null;
}

/** A change that can be made: how numbers move, and what the marker holds after. */
export interface MarkerUnitChange {
  to: string;
  analyteKey: string | null;
  lowerBound: number | null;
  upperBound: number | null;
  /** The marker's further units, each factor into the new unit. */
  units: MarkerUnitFactor[];
  /** One number from the marker's old unit in the new one. */
  convert(value: number): number;
}

export type MarkerUnitChangePlan =
  | { kind: "ok"; change: MarkerUnitChange }
  /** Nothing knows the pair: the person has to say the factor. */
  | { kind: "factorNeeded" }
  /** The marker's other units or a number would not survive the change. */
  | { kind: "refused" };

/**
 * `n` without the float noise of a conversion there and back (99.99999999999999
 * is 100). A number with more digits than a person types stays as it is, so
 * nothing is rounded away.
 */
function withoutNoise(n: number): number {
  const short = Number(n.toPrecision(10));
  return Math.abs(short - n) <= Math.abs(n) * 1e-13 ? short : n;
}

/** Plan the change from the marker's unit to `to`. Pure. */
export function planMarkerUnitChange(input: {
  marker: ChangingMarker;
  units: readonly MarkerUnitFactor[];
  to: string;
  /** The analyte the marker is under the new unit. */
  analyteKey: string | null;
  /** One old unit in the new one, as the person entered it. */
  factor?: number;
}): MarkerUnitChangePlan {
  const { marker, units, to, analyteKey } = input;
  const from = marker.unit.trim();
  const known = markerUnitFor(units, to);
  const factor =
    input.factor ?? (known ? withoutNoise(1 / known.factor) : undefined);
  const bridge = factor === undefined ? [] : [{ unit: from, factor }];
  const step = (value: number) =>
    convertLabValue({ analyteKey, value, from, to, markerUnits: bridge });
  const zero = step(0);
  if (!zero.ok) return { kind: "factorNeeded" };

  const convert = (value: number) => {
    const result = step(value);
    return result.ok ? withoutNoise(result.value) : Number.NaN;
  };
  const others = units.filter((u) => !sameLabUnit(u.unit, to));
  // A factor cannot say a scale with an offset (HbA1c in % and mmol/mol).
  if (others.length > 0 && zero.value !== 0) return { kind: "refused" };
  const after = [
    ...others.map((u) => ({ unit: u.unit, factor: convert(u.factor) })),
    ...bridge,
  ];
  const bound = (value: number | null) =>
    value === null ? null : convert(value);
  const lowerBound = bound(marker.lowerBound);
  const upperBound = bound(marker.upperBound);
  if (
    after.length > MARKER_UNIT_LIMIT ||
    after.some(
      (u) =>
        u.unit.length > STORED_UNIT_MAX ||
        !(u.factor > 0 && u.factor <= FACTOR_MAX),
    ) ||
    Number.isNaN(lowerBound) ||
    Number.isNaN(upperBound)
  ) {
    return { kind: "refused" };
  }
  return {
    kind: "ok",
    change: { to, analyteKey, lowerBound, upperBound, units: after, convert },
  };
}

/** The stored columns a unit change reads and writes. */
const CHANGED_COLUMNS = {
  value: true,
  unit: true,
  referenceLow: true,
  referenceHigh: true,
  sourceReferenceLow: true,
  sourceReferenceHigh: true,
  sourceValue: true,
  sourceUnit: true,
} as const;

export type ChangingReading = {
  [K in keyof typeof CHANGED_COLUMNS]: K extends "unit"
    ? string
    : K extends "sourceUnit"
      ? string | null
      : number | null;
};

/**
 * A stored reading after the change. Null when it stays: a text result, a
 * reading already in the new unit, or an old one in a third unit nothing
 * converts (it is shown in its own unit before and after).
 */
export function readingAfterUnitChange(
  row: ChangingReading,
  change: MarkerUnitChange,
): ChangingReading | null {
  if (row.value === null || sameLabUnit(row.unit, change.to)) return null;
  const inNewUnit = (value: number, from: string): number | null => {
    const result = convertLabValue({
      analyteKey: change.analyteKey,
      value,
      from,
      to: change.to,
      markerUnits: change.units,
    });
    return result.ok ? result.value : null;
  };
  const moved = (value: number | null): number | null => {
    const result = value === null ? null : inNewUnit(value, row.unit);
    return result === null ? null : withoutNoise(result);
  };
  const value = moved(row.value);
  if (value === null) return null;
  const windows = {
    referenceLow: moved(row.referenceLow),
    referenceHigh: moved(row.referenceHigh),
    sourceReferenceLow: moved(row.sourceReferenceLow),
    sourceReferenceHigh: moved(row.sourceReferenceHigh),
  };
  if (row.sourceValue === null || row.sourceUnit === null) {
    return {
      value,
      unit: change.to,
      ...windows,
      sourceValue: row.value,
      sourceUnit: row.unit.trim(),
    };
  }
  if (sameLabUnit(row.sourceUnit, change.to)) {
    return {
      value: row.sourceValue,
      unit: change.to,
      ...windows,
      sourceValue: null,
      sourceUnit: null,
    };
  }
  // Printed in a third unit: straight from the printed figure, so no second
  // conversion is stacked on the first. Only while both say the same number;
  // a factor taken off the marker since leaves the stored one in charge.
  const printed = inNewUnit(row.sourceValue, row.sourceUnit);
  return {
    value:
      printed !== null && Math.abs(printed - value) <= Math.abs(value) * 1e-9
        ? printed
        : value,
    unit: change.to,
    ...windows,
    sourceValue: row.sourceValue,
    sourceUnit: row.sourceUnit,
  };
}

/** The marker was edited after the change was planned; nothing was written. */
export class MarkerMovedError extends Error {}

/**
 * Write the readings after the change. Runs inside the edit's transaction,
 * after `lockMarker` and before the marker's own row and units are written.
 * The plan was made from a read outside the transaction, so it is checked
 * against the locked marker first. The readings are locked too: an edit of
 * one that is under way finishes before it is read here, and one that waits
 * finds the unit it was typed in gone (`PUT /api/labs/{id}`). Deleted
 * readings are converted with the rest, so an undo brings them back right.
 */
export async function convertMarkerReadings(
  tx: Prisma.TransactionClient,
  userId: string,
  planned: { marker: ChangingMarker; units: readonly MarkerUnitFactor[] },
  change: MarkerUnitChange,
): Promise<number> {
  const { marker } = planned;
  const current = await tx.biomarker.findFirst({
    where: {
      id: marker.id,
      userId,
      unit: marker.unit,
      lowerBound: marker.lowerBound,
      upperBound: marker.upperBound,
    },
    select: { id: true },
  });
  const units = await unitsOf(tx, userId, marker.id);
  if (!current || JSON.stringify(units) !== JSON.stringify(planned.units)) {
    throw new MarkerMovedError();
  }
  await tx.$queryRaw`SELECT id FROM lab_results WHERE biomarker_id = ${marker.id} AND user_id = ${userId} ORDER BY id FOR UPDATE`;
  const rows = await tx.labResult.findMany({
    where: { userId, biomarkerId: marker.id, value: { not: null } },
    select: { id: true, ...CHANGED_COLUMNS },
  });
  let changed = 0;
  for (const { id, ...row } of rows) {
    const data = readingAfterUnitChange(row, change);
    if (!data) {
      if (sameLabUnit(row.unit, marker.unit)) {
        throw new Error("a reading of the marker did not convert");
      }
      continue;
    }
    await tx.labResult.update({ where: { id }, data });
    changed += 1;
  }
  return changed;
}
