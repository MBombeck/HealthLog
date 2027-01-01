/**
 * The range and the factors an edit of a marker sends, against the unit the
 * marker has now.
 */
import { markerHasNoUnit } from "./dimensionless";
import { asStored, sameFigure } from "./same-figure";
import { labValueOnMarkerScale, type ResolvedBiomarker } from "./serialise";
import type { MarkerUnitFactor } from "./unit-conversion/convert";
import { unitMovedRecently } from "./unit-moved";
import { sameLabUnit } from "./unit-normalise";

interface Bounds {
  lowerBound?: number | null;
  upperBound?: number | null;
}

/**
 * The edit's bounds in the unit the marker has after it. Null refuses the
 * edit: a bound does not convert; factors, which point into a unit, were made
 * for another; or new numbers name no unit shortly after the marker's changed
 * (`unit-moved.ts`). Numbers sent back as they are stored change nothing and
 * pass.
 */
export function boundsInMarkerUnit(
  marker: Pick<ResolvedBiomarker, "unit" | "analyteKey" | "unitChangedAt"> & {
    lowerBound: number | null;
    upperBound: number | null;
  },
  units: readonly MarkerUnitFactor[],
  sent: Bounds & {
    unit?: string;
    numbersUnit?: string;
    units?: readonly MarkerUnitFactor[];
  },
  /** The unit change this edit makes, when it makes one that converts. */
  change: { convert(value: number): number } | null = null,
): Bounds | null {
  const { numbersUnit } = sent;
  const lowerBound = asStored(sent.lowerBound, marker.lowerBound);
  const upperBound = asStored(sent.upperBound, marker.upperBound);
  const asSent = { lowerBound, upperBound };
  const edit = { ...sent, ...asSent };
  if (
    edit.unit !== undefined &&
    !sameLabUnit(edit.unit, marker.unit) &&
    !markerHasNoUnit(marker.unit)
  ) {
    return boundsWithUnitChange(marker, edit, change);
  }
  if (numbersUnit === undefined) {
    const changed =
      (lowerBound != null && lowerBound !== marker.lowerBound) ||
      (upperBound != null && upperBound !== marker.upperBound) ||
      (edit.units ?? []).some(
        (own) =>
          !units.some(
            (held) =>
              sameLabUnit(held.unit, own.unit) &&
              sameFigure(own.factor, held.factor),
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
  return eachBound(edit, (bound) =>
    labValueOnMarkerScale(bound, numbersUnit, { ...marker, units }),
  );
}

/**
 * The bounds of an edit that gives the marker another unit. They are in the
 * unit `numbersUnit` names. Without it they are in the new one, unless one of
 * them is the stored bound: a form that sends its whole state back sends the
 * range as it was shown, and both bounds of a range are in one unit. A stored
 * bound is left out, since it moves with the values or gives way with them.
 */
function boundsWithUnitChange(
  marker: {
    unit: string;
    lowerBound: number | null;
    upperBound: number | null;
  },
  edit: Bounds & { unit?: string; numbersUnit?: string },
  change: { convert(value: number): number } | null,
): Bounds | null {
  const echoes = (["lowerBound", "upperBound"] as const).some(
    (key) => edit[key] != null && edit[key] === marker[key],
  );
  const typedIn =
    edit.numbersUnit ?? (echoes ? marker.unit : (edit.unit ?? ""));
  if (sameLabUnit(typedIn, edit.unit ?? "")) return edit;
  if (!sameLabUnit(typedIn, marker.unit)) return null;
  const moved = (key: "lowerBound" | "upperBound") => {
    const bound = edit[key];
    if (bound == null) return bound;
    return bound === marker[key] || !change ? undefined : change.convert(bound);
  };
  return { lowerBound: moved("lowerBound"), upperBound: moved("upperBound") };
}

/** Both bounds through `convert`; null when one does not convert. */
function eachBound(
  bounds: Bounds,
  convert: (bound: number) => number | null,
): Bounds | null {
  const moved = (bound: number | null | undefined) =>
    bound == null ? bound : (convert(bound) ?? Number.NaN);
  const lowerBound = moved(bounds.lowerBound);
  const upperBound = moved(bounds.upperBound);
  return Number.isNaN(lowerBound) || Number.isNaN(upperBound)
    ? null
    : { lowerBound, upperBound };
}
