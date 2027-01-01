/**
 * v1.18.1 — server-authoritative lab-result DTO resolution.
 *
 * A lab row resolves its display name + unit + reference bounds in ONE place:
 *
 *  - If the row links a `Biomarker` (`biomarkerId` set), the canonical name,
 *    unit, and reference bounds come FROM THE BIOMARKER. The per-row legacy
 *    `analyte` / `unit` / `reference*` columns are ignored — they are stale
 *    historical truth at that point.
 *  - If the row is unlinked (legacy / pre-backfill), it falls back to its own
 *    free-text `analyte` / `unit` / `reference*` columns.
 *
 * On top of that the reading's OWN printed window wins. A lab report states
 * the range its method and device produce right beside the value, and that is
 * the window a physician evaluates against; the catalog band is the net for
 * readings that carry none. `resolveEffectiveReferenceRange` owns that
 * precedence and this file is one of its callers, not a second copy of it.
 *
 * The DTO therefore carries three windows and says which one is in force:
 *
 *  - `referenceLow` / `referenceHigh` — the EFFECTIVE bounds, the ones
 *    `rangeStatus` was computed from. A client that reads only these fields
 *    (including an iOS build that predates the source window) renders the
 *    right numbers and the right verdict with no change of its own.
 *  - `catalogReferenceLow` / `catalogReferenceHigh` — the catalog band, so a
 *    surface can paint both and show where they part.
 *  - `sourceReferenceLow` / `sourceReferenceHigh` / `sourceReferenceText` —
 *    what the report printed, the last verbatim. For a reading converted into
 *    its marker's unit the bounds were converted with the value, but the text
 *    is still in the unit the report printed, so it is never sent as
 *    `sourceReferenceText` (that would put two units in one statement): it
 *    travels as `printedReferenceText`, in `sourceUnit`.
 *
 * The number travels with its unit. `resolveLabReading` is the one place a
 * row's stored figure is put on its marker's scale (or, when its unit does not
 * convert, kept in its own unit without the marker's band), so no surface
 * prints a stored number beside a unit it is not in.
 *
 * `referenceOrigin` names which window is in force and
 * `referenceDivergesFromCatalog` flags the case a reader must be told about.
 * Every value is resolved server-side; neither client recomputes a range,
 * guesses a unit, or re-derives the verdict.
 *
 * The two serialisers below spell every field out rather than spreading a
 * shared helper: `written-outcome-response-consumer-guard` walks these object
 * literals to enumerate the response leaves and pair each with a client
 * reader, and a spread of a function call hides them from it. A field added
 * here must be visible there.
 */
import {
  markerHasNoUnit,
  unitNotStated,
  withLabUnit,
} from "@/lib/labs/dimensionless";
import { censoredBound } from "@/lib/labs/reading-keys";
import {
  classifyAgainstEffectiveRange,
  resolveEffectiveReferenceRange,
  type EffectiveReferenceRange,
  type ReferenceRangeOrigin,
  type ReferenceRangeStatus,
} from "@/lib/labs/reference-range";
import {
  convertLabRange,
  convertLabValue,
  type MarkerUnitFactor,
} from "@/lib/labs/unit-conversion/convert";
import { sameLabUnit } from "@/lib/labs/unit-normalise";

/** The minimal biomarker shape the resolver needs (no encrypted context). */
export interface ResolvedBiomarker {
  id: string;
  name: string;
  unit: string;
  lowerBound: number | null;
  upperBound: number | null;
  panel: string | null;
  /** Which analyte the marker is (catalog slug or registry-only key), if known. */
  analyteKey: string | null;
  /** When the marker last got another unit; null when it never did. */
  unitChangedAt: Date | null;
  /**
   * The further units the person gave the marker, each with its factor
   * (`withMarkerUnits`).
   */
  units?: readonly MarkerUnitFactor[];
}

/** The lab-result row shape the resolver reads (Prisma row subset). */
export interface LabRow {
  id: string;
  panel: string | null;
  analyte: string;
  /** Numeric reading; null for a qualitative row (see `valueText`). */
  value: number | null;
  /** v1.18.9 — qualitative result text; null for a numeric row. */
  valueText: string | null;
  unit: string;
  referenceLow: number | null;
  referenceHigh: number | null;
  /** The window the source report printed for THIS reading. */
  sourceReferenceLow: number | null;
  sourceReferenceHigh: number | null;
  sourceReferenceText: string | null;
  takenAt: Date;
  source: string;
  biomarkerId: string | null;
  /**
   * When the reading was converted into the marker's unit: the value and unit
   * as the report printed them. Both null for a reading stored as stated.
   */
  sourceValue: number | null;
  sourceUnit: string | null;
  noteEncrypted: Uint8Array | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The columns `resolveLabFields` needs off a lab row. */
export type LabFieldRow = Pick<
  LabRow,
  | "analyte"
  | "unit"
  | "referenceLow"
  | "referenceHigh"
  | "sourceReferenceLow"
  | "sourceReferenceHigh"
  | "sourceReferenceText"
  | "sourceUnit"
  | "panel"
  | "biomarkerId"
>;

/** What every lab surface reads off a row: identity, unit, and one window. */
export interface ResolvedLabFields {
  analyte: string;
  unit: string;
  panel: string | null;
  /** The bounds in force for this reading — source window first, catalog next. */
  referenceLow: number | null;
  referenceHigh: number | null;
  /** The catalog band, so a surface can show both windows. */
  catalogReferenceLow: number | null;
  catalogReferenceHigh: number | null;
  /** What the source report printed for this reading. */
  sourceReferenceLow: number | null;
  sourceReferenceHigh: number | null;
  /** Null for a converted reading; see `printedReferenceText`. */
  sourceReferenceText: string | null;
  /**
   * A converted reading's printed range text, verbatim, in `sourceUnit` (the
   * unit the report printed); null for every other reading.
   */
  printedReferenceText: string | null;
  referenceOrigin: ReferenceRangeOrigin;
  referenceDivergesFromCatalog: boolean;
  /** The resolved window as one value, for callers that pass it on. */
  effectiveRange: EffectiveReferenceRange;
}

/**
 * Resolve the canonical name / unit / window / panel for a lab row.
 *
 * Two resolutions happen here, in this order:
 *
 *  1. Identity + catalog band: the linked biomarker wins over the row's legacy
 *     free-text columns (an unlinked pre-backfill row falls back to its own).
 *  2. The window in force: the reading's printed source range wins over the
 *     catalog band, through `resolveEffectiveReferenceRange`.
 *
 * Not exported: the unit it names is the marker's, and the stored number is
 * not always in it. Every reader goes through `resolveLabReading`, which
 * returns the number together with the unit and the window it belongs to.
 */
function resolveLabFields(
  row: LabFieldRow,
  biomarker: ResolvedBiomarker | null | undefined,
): ResolvedLabFields {
  const identity = biomarker
    ? {
        analyte: biomarker.name,
        unit: biomarker.unit,
        panel: biomarker.panel,
        catalogLow: biomarker.lowerBound,
        catalogHigh: biomarker.upperBound,
      }
    : {
        analyte: row.analyte,
        unit: row.unit,
        panel: row.panel,
        catalogLow: row.referenceLow,
        catalogHigh: row.referenceHigh,
      };

  const effectiveRange = resolveEffectiveReferenceRange(
    identity.catalogLow,
    identity.catalogHigh,
    row,
  );

  return {
    analyte: identity.analyte,
    unit: identity.unit,
    panel: identity.panel,
    referenceLow: effectiveRange.low,
    referenceHigh: effectiveRange.high,
    catalogReferenceLow: effectiveRange.catalogLow,
    catalogReferenceHigh: effectiveRange.catalogHigh,
    sourceReferenceLow: row.sourceReferenceLow,
    sourceReferenceHigh: row.sourceReferenceHigh,
    sourceReferenceText: effectiveRange.sourceText,
    printedReferenceText: effectiveRange.printed?.text ?? null,
    referenceOrigin: effectiveRange.origin,
    referenceDivergesFromCatalog: effectiveRange.divergesFromCatalog,
    effectiveRange,
  };
}

/** The columns `resolveLabReading` needs off a lab row. */
export type LabReadingRow = LabFieldRow &
  Pick<LabRow, "value" | "valueText" | "sourceValue">;

/**
 * The columns `resolveLabReading` reads off a row and its marker, as a Prisma
 * `select`, so a reader cannot leave out the one that makes a conversion
 * possible (`analyteKey`). The person's own units of a marker are not in it:
 * they matter only to a row in another unit, and `withMarkerUnits` reads them
 * when there is one.
 */
export const LAB_READING_SELECT = {
  analyte: true,
  panel: true,
  value: true,
  valueText: true,
  unit: true,
  referenceLow: true,
  referenceHigh: true,
  sourceReferenceLow: true,
  sourceReferenceHigh: true,
  sourceReferenceText: true,
  sourceUnit: true,
  sourceValue: true,
  biomarkerId: true,
  biomarker: {
    select: {
      id: true,
      name: true,
      unit: true,
      lowerBound: true,
      upperBound: true,
      panel: true,
      analyteKey: true,
      unitChangedAt: true,
    },
  },
} as const;

/**
 * A text result as every surface shows it. A bound ("<0.5") is a number in a
 * unit, and the one it was printed in stays on the row when the marker takes
 * another: the text then names it, since nothing beside it would. Everything
 * else is the stored text.
 */
export function shownResultText(
  row: Pick<LabRow, "valueText" | "unit">,
  marker: { unit: string } | null | undefined,
): string | null {
  if (row.valueText === null || !marker || !keepsOwnUnit(row.unit, marker)) {
    return row.valueText;
  }
  const bound = censoredBound(row.valueText);
  return bound && bound.unit === null
    ? withLabUnit(row.valueText.trim(), row.unit)
    : row.valueText;
}

/**
 * The unit a new reading is stored under: its marker's, except for a bound
 * ("<0.5") the report stated in another. That one is not converted, so it
 * keeps the unit it is a number in and is shown with it.
 */
export function unitForStorage(
  valueText: string | null | undefined,
  stated: string | null | undefined,
  marker: { unit: string },
): string {
  const own = stated?.trim() ?? "";
  return valueText && censoredBound(valueText) && keepsOwnUnit(own, marker)
    ? own
    : marker.unit;
}

/** Whether a text result states a unit of its own beside its marker's. */
function keepsOwnUnit(unit: string, marker: { unit: string }): boolean {
  return !markerHasNoUnit(unit) && !sameLabUnit(unit, marker.unit);
}

/**
 * Whether nobody knows which unit a row's number is in: sent without one
 * shortly after its marker's changed (`unit-moved.ts`). A bound ("<0.5")
 * stored without a unit under a marker that never changed its own was read in
 * the marker's all along, and still is.
 */
export function unitIsMissing(
  row: Pick<LabRow, "value" | "valueText" | "unit">,
  marker: Pick<ResolvedBiomarker, "unit" | "unitChangedAt"> | null | undefined,
): boolean {
  if (!marker || !unitNotStated(row.unit, marker)) return false;
  if (row.value !== null) return true;
  const bound = row.valueText === null ? null : censoredBound(row.valueText);
  return marker.unitChangedAt !== null && bound?.unit === null;
}

/** Whether a row is a text result whose number is not in its marker's unit. */
function textKeepsOwnUnit(
  row: Pick<LabRow, "value" | "valueText" | "unit">,
  marker: Pick<ResolvedBiomarker, "unit" | "unitChangedAt">,
): boolean {
  if (row.value !== null) return false;
  return keepsOwnUnit(row.unit, marker) || unitIsMissing(row, marker);
}

/** One reading as every lab surface shows it: the number with its unit. */
export interface ResolvedLabReading extends ResolvedLabFields {
  /** The number in `unit`; null for a qualitative reading. */
  value: number | null;
  /** The text result as shown (`shownResultText`); null for a number. */
  valueText: string | null;
  /** The verdict of `value` against `effectiveRange`. */
  rangeStatus: ReferenceRangeStatus;
  /** True when `value` is a conversion of what the report printed. */
  converted: boolean;
  /** The value and unit the report printed; both null when not converted. */
  sourceValue: number | null;
  sourceUnit: string | null;
  /**
   * False for a linked numeric reading stored in a unit that does not convert
   * into its marker's or without one (`unitNotStated`), and for a text result
   * kept in a unit of its own: `value` and `unit` are then the row's own and
   * the marker's band is not applied. A series in the marker's unit leaves it out.
   */
  onMarkerScale: boolean;
  /** `unitIsMissing`: shown as such, and compared with nothing. */
  unitMissing: boolean;
}

/**
 * `value`, stored in `unit`, on the marker's scale: converted when the units
 * differ and the marker's own units or the registry have the pair, null when
 * neither does. The one rule for a bare number; `resolveLabReading` applies it
 * to a whole row.
 */
export function labValueOnMarkerScale(
  value: number,
  unit: string,
  marker: Pick<ResolvedBiomarker, "unit" | "analyteKey" | "units">,
): number | null {
  if (sameLabUnit(unit, marker.unit)) return value;
  if (unitNotStated(unit, marker)) return null;
  const converted = convertLabValue({
    analyteKey: marker.analyteKey,
    value,
    from: unit,
    to: marker.unit,
    markerUnits: marker.units,
  });
  return converted.ok ? converted.value : null;
}

/**
 * Resolve a lab row to the reading every surface shows: name, panel, the
 * number, its unit, the window it is judged against and the verdict, all in
 * one unit.
 *
 * Every write stores a reading in its marker's unit, but an older one may
 * still carry another (the backfill linked a group under the unit of its
 * newest reading). Such a row is converted into the marker's unit by the
 * factor the person gave that unit or through the unit-conversion registry,
 * its printed window with it, and reports the stored figure as what was
 * printed. When the pair does not convert, the row keeps its own number and
 * unit and is judged only against the window its report printed: the marker's
 * band is in another unit and would give a verdict about a number nobody
 * measured.
 */
export function resolveLabReading(
  row: LabReadingRow,
  biomarker: ResolvedBiomarker | null | undefined,
): ResolvedLabReading {
  const shown = {
    valueText: shownResultText(row, biomarker),
    unitMissing: unitIsMissing(row, biomarker),
  };
  if (
    !biomarker ||
    (row.value === null && !textKeepsOwnUnit(row, biomarker)) ||
    sameLabUnit(row.unit, biomarker.unit)
  ) {
    return {
      ...asReading(resolveLabFields(row, biomarker), row.value, row, true),
      ...shown,
    };
  }
  const value =
    row.value === null
      ? null
      : labValueOnMarkerScale(row.value, row.unit, biomarker);
  if (value === null) {
    const ownScale = {
      ...biomarker,
      unit: row.unit,
      lowerBound: null,
      upperBound: null,
    };
    return {
      ...asReading(resolveLabFields(row, ownScale), row.value, row, false),
      ...shown,
    };
  }
  // The printed window is in the row's unit; it moves with the value or is
  // dropped (the marker's own band then judges the reading). Its text stays in
  // the unit it was printed in, which `sourceUnit` names.
  const printed = convertLabRange({
    analyteKey: biomarker.analyteKey,
    low: row.sourceReferenceLow,
    high: row.sourceReferenceHigh,
    from: row.unit,
    to: biomarker.unit,
    markerUnits: biomarker.units,
  });
  const printedAs = conversionFields(row);
  const source = printedAs.converted
    ? printedAs
    : { sourceValue: row.value, sourceUnit: row.unit.trim() };
  const fields = resolveLabFields(
    {
      ...row,
      sourceReferenceLow: printed.ok ? printed.low : null,
      sourceReferenceHigh: printed.ok ? printed.high : null,
      sourceUnit: source.sourceUnit,
    },
    biomarker,
  );
  return { ...asReading(fields, value, source, true), ...shown };
}

function asReading(
  fields: ResolvedLabFields,
  value: number | null,
  source: Pick<LabRow, "sourceValue" | "sourceUnit">,
  onMarkerScale: boolean,
): Omit<ResolvedLabReading, "valueText" | "unitMissing"> {
  const conversion = conversionFields({ ...source, unit: fields.unit });
  return {
    ...fields,
    value,
    rangeStatus: classifyAgainstEffectiveRange(value, fields.effectiveRange),
    converted: conversion.converted,
    sourceValue: conversion.sourceValue,
    sourceUnit: conversion.sourceUnit,
    onMarkerScale,
  };
}

/**
 * Serialise a lab row to the list DTO — never echoes the encrypted note bytes
 * (only the `hasNote` flag) and resolves name/unit/range server-side.
 */
export function serialiseLabResult(
  row: LabRow,
  biomarker?: ResolvedBiomarker | null,
) {
  const resolved = resolveLabReading(row, biomarker);
  return {
    id: row.id,
    biomarkerId: row.biomarkerId,
    panel: resolved.panel,
    analyte: resolved.analyte,
    value: resolved.value,
    valueText: resolved.valueText,
    unit: resolved.unit,
    unitMissing: resolved.unitMissing,
    converted: resolved.converted,
    sourceValue: resolved.sourceValue,
    sourceUnit: resolved.sourceUnit,
    referenceLow: resolved.referenceLow,
    referenceHigh: resolved.referenceHigh,
    catalogReferenceLow: resolved.catalogReferenceLow,
    catalogReferenceHigh: resolved.catalogReferenceHigh,
    sourceReferenceLow: resolved.sourceReferenceLow,
    sourceReferenceHigh: resolved.sourceReferenceHigh,
    sourceReferenceText: resolved.sourceReferenceText,
    printedReferenceText: resolved.printedReferenceText,
    referenceOrigin: resolved.referenceOrigin,
    referenceDivergesFromCatalog: resolved.referenceDivergesFromCatalog,
    takenAt: row.takenAt.toISOString(),
    source: row.source,
    hasNote: row.noteEncrypted !== null,
    // A qualitative row has no number to place against bounds, so it reports
    // the neutral "unknown" rather than a fabricated in/out verdict.
    rangeStatus: resolved.rangeStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Whether the stored number is a conversion, and what the report printed. A
 * reading stored as stated reports `converted: false` and two nulls, and so
 * does one whose two units are spellings of one ("10^3/µL" and "10³/µL").
 */
function conversionFields(
  row: Pick<LabRow, "sourceValue" | "sourceUnit" | "unit">,
) {
  const sourceValue = row.sourceValue ?? null;
  const sourceUnit = row.sourceUnit ?? null;
  return sourceValue === null ||
    sourceUnit === null ||
    sameLabUnit(sourceUnit, row.unit)
    ? { converted: false, sourceValue: null, sourceUnit: null }
    : { converted: true, sourceValue, sourceUnit };
}

/**
 * Serialise a lab row to the detail DTO — same as the list DTO but carries the
 * decrypted `note` instead of the `hasNote` flag.
 */
export function serialiseLabResultDetail(
  row: LabRow,
  biomarker: ResolvedBiomarker | null | undefined,
  note: string | null,
) {
  const resolved = resolveLabReading(row, biomarker);
  return {
    id: row.id,
    biomarkerId: row.biomarkerId,
    panel: resolved.panel,
    analyte: resolved.analyte,
    value: resolved.value,
    valueText: resolved.valueText,
    unit: resolved.unit,
    unitMissing: resolved.unitMissing,
    converted: resolved.converted,
    sourceValue: resolved.sourceValue,
    sourceUnit: resolved.sourceUnit,
    referenceLow: resolved.referenceLow,
    referenceHigh: resolved.referenceHigh,
    catalogReferenceLow: resolved.catalogReferenceLow,
    catalogReferenceHigh: resolved.catalogReferenceHigh,
    sourceReferenceLow: resolved.sourceReferenceLow,
    sourceReferenceHigh: resolved.sourceReferenceHigh,
    sourceReferenceText: resolved.sourceReferenceText,
    printedReferenceText: resolved.printedReferenceText,
    referenceOrigin: resolved.referenceOrigin,
    referenceDivergesFromCatalog: resolved.referenceDivergesFromCatalog,
    takenAt: row.takenAt.toISOString(),
    source: row.source,
    note,
    rangeStatus: resolved.rangeStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
