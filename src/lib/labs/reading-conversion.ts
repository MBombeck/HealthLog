/**
 * A lab reading, written in its marker's unit.
 *
 * Every reading is stored under the unit of its marker. A reading that states
 * the same unit (spelling aside) goes in as it is. One that states another is
 * converted when the person added that unit to the marker with a factor
 * (`BiomarkerUnit`), or when the marker's analyte is known and the registry has
 * the pair, keeping what the report printed beside it (`sourceValue`, `sourceUnit`) so a
 * number nobody typed can always be traced back. Anything else is refused,
 * exactly as before: the number is never kept under a unit it is not in.
 *
 * The report's own reference window is in the unit the report printed, so it is
 * converted with the value; a verdict that compared a converted value with an
 * unconverted window would be wrong. Full precision is stored, rounding is for
 * display.
 */
import type { PrismaClient } from "@/generated/prisma/client";

import { ensureAnalyteKey } from "./analyte-key-store";
import { mintedBounds } from "./minted-bounds";
import { isDimensionlessUnit } from "./dimensionless";
import {
  convertLabRange,
  convertLabValue,
  type ConversionRefusal,
  type MarkerUnitFactor,
} from "./unit-conversion/convert";
import { planMarkerUnitChange } from "./marker-unit-change";
import { sameLabUnit } from "./unit-normalise";

export interface ReadingMarker {
  id: string;
  name: string;
  unit: string;
  analyteKey?: string | null;
  /** Set on the caller's object when the first numeric unit replaces them. */
  lowerBound?: number | null;
  upperBound?: number | null;
}

export type ReadingInMarkerUnit =
  | {
      ok: true;
      converted: false;
      value: number;
      sourceReferenceLow: number | null;
      sourceReferenceHigh: number | null;
    }
  | {
      ok: true;
      converted: true;
      value: number;
      sourceReferenceLow: number | null;
      sourceReferenceHigh: number | null;
      /** The value as the report printed it. */
      sourceValue: number;
      /** The unit as the report printed it, trimmed. */
      sourceUnit: string;
    }
  | { ok: false; reason: ReadingRefusal };

/**
 * Why a reading cannot be written under its marker: a conversion the registry
 * cannot make, or `marker_unit_unset`, a marker with no unit that already
 * holds numbers. Those numbers were stored stating no unit, so no unit can be
 * chosen for them after the fact; the person sets the marker's unit first.
 */
export type ReadingRefusal = ConversionRefusal | "marker_unit_unset";

export async function readingInMarkerUnit(
  client: Pick<PrismaClient, "biomarker" | "labResult" | "$queryRaw">,
  input: {
    marker: ReadingMarker;
    value: number;
    /** The unit the reading states; undefined means the marker's own. */
    unit: string | undefined;
    sourceReferenceLow: number | null;
    sourceReferenceHigh: number | null;
    /**
     * False for an add-only delegate: a marker without a unit is not given
     * one, which would also replace the range stored on it.
     */
    mayAdoptUnit?: boolean;
  },
): Promise<ReadingInMarkerUnit> {
  const { marker, value, unit, sourceReferenceLow, sourceReferenceHigh } =
    input;
  const adoption =
    unit === undefined
      ? "kept"
      : await adoptFirstNumericUnit(
          client,
          marker,
          unit,
          { low: sourceReferenceLow, high: sourceReferenceHigh },
          input.mayAdoptUnit ?? true,
        );
  if (adoption === "unset") return { ok: false, reason: "marker_unit_unset" };
  if (adoption === "adopted") {
    return {
      ok: true,
      converted: false,
      value,
      sourceReferenceLow,
      sourceReferenceHigh,
    };
  }
  if (unit === undefined || sameLabUnit(unit, marker.unit)) {
    return {
      ok: true,
      converted: false,
      value,
      sourceReferenceLow,
      sourceReferenceHigh,
    };
  }

  const analyteKey = await ensureAnalyteKey(client, marker);
  const markerUnits = await factorsInto(client, marker, analyteKey);
  if (!markerUnits) return { ok: false, reason: "unknown_unit" };
  const converted = convertLabValue({
    analyteKey,
    value,
    from: unit,
    to: marker.unit,
    markerUnits,
  });
  if (!converted.ok) return { ok: false, reason: converted.reason };

  // The printed window is in the printed unit; move it with the value.
  const range = convertLabRange({
    analyteKey,
    low: sourceReferenceLow,
    high: sourceReferenceHigh,
    from: unit,
    to: marker.unit,
    markerUnits,
  });
  if (!range.ok) return { ok: false, reason: range.reason };

  return {
    ok: true,
    converted: true,
    value: converted.value,
    sourceReferenceLow: range.low,
    sourceReferenceHigh: range.high,
    sourceValue: value,
    sourceUnit: unit.trim(),
  };
}

/**
 * The marker's further units as factors into `marker.unit`, the unit the
 * caller read earlier and stores the reading under. An import can hold a
 * marker for minutes, and its unit may change meanwhile (#1785): the stored
 * factors then point into the new unit, so they are turned back into the
 * caller's. The reading is written in the old unit and read on the marker's
 * scale like every other such row. Unit and factors come from one statement,
 * so they always belong together. Null when the new unit does not lead back.
 */
async function factorsInto(
  client: Pick<PrismaClient, "$queryRaw">,
  marker: ReadingMarker,
  analyteKey: string | null,
): Promise<MarkerUnitFactor[] | null> {
  const rows = await client.$queryRaw<
    { markerUnit: string; unit: string | null; factor: number | null }[]
  >`SELECT b.unit AS "markerUnit", u.unit, u.factor
    FROM biomarkers b LEFT JOIN biomarker_units u ON u.biomarker_id = b.id
    WHERE b.id = ${marker.id} ORDER BY u.created_at, u.id`;
  const units = rows.flatMap((r) =>
    r.unit !== null && r.factor !== null
      ? [{ unit: r.unit, factor: r.factor }]
      : [],
  );
  const now = rows[0]?.markerUnit ?? marker.unit;
  if (sameLabUnit(now, marker.unit)) return units;
  const back = planMarkerUnitChange({
    marker: { id: marker.id, unit: now, lowerBound: null, upperBound: null },
    units,
    to: marker.unit,
    analyteKey,
  });
  return back.kind === "ok" ? back.change.units : null;
}

/**
 * A marker minted from a text result ("SEE NOTE", "negative") has no unit,
 * and once it holds a reading its unit is locked, so the first number to
 * arrive was refused against an empty unit nothing had ever chosen. While
 * every reading the marker holds is text there is no number the unit could
 * contradict, so the first numeric reading gives the marker its unit, the
 * dimensionless "1" included. The update only matches a marker whose unit is
 * still empty, so two readings racing for it cannot both win; the loser reads
 * the winner's unit and is compared against it. `marker.unit` is set on the
 * caller's object, which writes the reading under it. The adoption is not in
 * the reading's transaction: if the write fails after it, the marker keeps
 * the unit the reading stated, which is the unit its next reading will state.
 *
 * A marker without a unit that already holds numbers (a value typed before
 * any unit was chosen) does not take one from the next reading (#1421). Those
 * numbers stated no unit, and stamping the incoming one on them could change
 * their magnitude: a haemoglobin typed as 14 (meaning g/dL) would read as
 * 14 g/L once a 140 g/L arrived. The reading is refused as
 * `marker_unit_unset` instead, and the person sets the marker's unit, which
 * is a decision about the numbers already held, before it is written.
 *
 * The range the marker holds came with no unit: the text result it was minted
 * from stated none. Numbers stated without a unit are dimensionless, so they
 * stay only when the adopted unit is the unity ("1"), the ratio a text result
 * beside "10 - 20" usually is. Under any other unit they are not a window
 * (a "30 - 100" printed in ng/mL is not one in nmol/L, and there is no unit
 * to convert from), so they give way to the window this reading printed in
 * the unit it states, or to none, the way a marker this reading had minted
 * would have started.
 */
async function adoptFirstNumericUnit(
  client: Pick<PrismaClient, "biomarker" | "labResult">,
  marker: ReadingMarker,
  unit: string,
  printed: { low: number | null; high: number | null },
  mayAdopt: boolean,
): Promise<"adopted" | "kept" | "unset"> {
  const stated = unit.trim();
  if (marker.unit.trim() !== "" || stated === "") return "kept";
  if (!mayAdopt) return "unset";
  const numeric = await client.labResult.count({
    where: { biomarkerId: marker.id, value: { not: null }, deletedAt: null },
  });
  if (numeric > 0) return "unset";
  const bounds = isDimensionlessUnit(stated)
    ? null
    : mintedBounds(printed.low, printed.high);
  const { count } = await client.biomarker.updateMany({
    where: { id: marker.id, unit: "" },
    data: { unit: stated, ...bounds },
  });
  if (count === 0) {
    // Another reading set the unit first: carry on with the one it chose,
    // which the caller then compares as usual.
    const current = await client.biomarker.findUnique({
      where: { id: marker.id },
      select: { unit: true },
    });
    if (current) marker.unit = current.unit;
    return "kept";
  }
  marker.unit = stated;
  if (bounds) {
    marker.lowerBound = bounds.lowerBound;
    marker.upperBound = bounds.upperBound;
  }
  return "adopted";
}
