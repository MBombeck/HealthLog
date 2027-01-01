/**
 * The range and the factors an edit of a marker sends, against the unit the
 * marker has now.
 */
import { labValueOnMarkerScale, type ResolvedBiomarker } from "./serialise";
import type { MarkerUnitFactor } from "./unit-conversion/convert";
import { unitMovedRecently } from "./unit-moved";
import { sameLabUnit } from "./unit-normalise";

interface Bounds {
  lowerBound?: number | null;
  upperBound?: number | null;
}

/**
 * The edit's bounds in the marker's unit. One typed in the unit the marker had
 * before (`numbersUnit`) is converted. Null refuses the edit: the bound does
 * not convert; factors, which point into a unit, were made for another; or new
 * numbers name no unit shortly after the marker's changed (`unit-moved.ts`).
 * An edit that sends `unit` states what its numbers are in. Numbers sent back
 * as they are stored change nothing and pass.
 */
export function boundsInMarkerUnit(
  marker: Pick<ResolvedBiomarker, "unit" | "analyteKey"> & {
    lowerBound: number | null;
    upperBound: number | null;
    unitChangedAt?: Date | null;
  },
  units: readonly MarkerUnitFactor[],
  edit: Bounds & {
    unit?: string;
    numbersUnit?: string;
    units?: readonly MarkerUnitFactor[];
  },
): Bounds | null {
  const { lowerBound, upperBound, numbersUnit } = edit;
  const asSent = { lowerBound, upperBound };
  if (numbersUnit === undefined) {
    const changed =
      (lowerBound != null && lowerBound !== marker.lowerBound) ||
      (upperBound != null && upperBound !== marker.upperBound) ||
      (edit.units ?? []).some(
        (sent) =>
          !units.some(
            (held) =>
              sameLabUnit(held.unit, sent.unit) && held.factor === sent.factor,
          ),
      );
    return changed &&
      edit.unit === undefined &&
      unitMovedRecently(marker.unitChangedAt)
      ? null
      : asSent;
  }
  if (sameLabUnit(numbersUnit, edit.unit ?? marker.unit)) return asSent;
  if (edit.unit !== undefined || edit.units !== undefined) return null;
  const moved = (bound: number | null | undefined) =>
    bound == null
      ? bound
      : (labValueOnMarkerScale(bound, numbersUnit, { ...marker, units }) ??
        Number.NaN);
  const bounds = {
    lowerBound: moved(lowerBound),
    upperBound: moved(upperBound),
  };
  return Number.isNaN(bounds.lowerBound) || Number.isNaN(bounds.upperBound)
    ? null
    : bounds;
}
