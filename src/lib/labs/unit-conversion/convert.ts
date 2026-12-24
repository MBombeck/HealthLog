/**
 * Convert a lab value, or a reference range, between units. Pure, no I/O.
 *
 * The rules, in order:
 *
 *   1. The same unit written two ways (`mmol/l`, `mmol/L`) is the same unit and
 *      the value is returned as it is.
 *   2. Two units in one scale family (`mg/L`, `g/dL`) convert by their power of
 *      ten, for any analyte, with no key. This is `via: "scale"`.
 *   3. Anything else needs the analyte's entry in the registry (`via:
 *      "analyte"`): each unit is moved to a unit the entry lists by scale where
 *      needed, then unit -> hub -> unit.
 *
 *   0. Before 2 and 3: a unit the person added to the marker with a factor of
 *      their own (`markerUnits`, the `BiomarkerUnit` rows) converts by that
 *      factor into the marker's unit. This is `via: "marker"`. Their choice
 *      wins over the tables: they read the report, and a lab that prints
 *      "mil" means one number on its own reports.
 *
 * Everything else is a refusal, never a guess: an unknown unit, an analyte with
 * no entry, a value that is not finite. A mass to amount pair asked for without
 * an analyte key is an `unknown_analyte` refusal: it is never a scale pair.
 */
import { normaliseLabUnit } from "../unit-normalise";
import {
  analyteConversionFor,
  type Affine,
  type AnalyteConversion,
} from "./registry";
import { scaleUnitOf, shiftPowerOfTen } from "./scale";
import { ownValue } from "@/lib/own-key";

export type ConversionRefusal =
  "unknown_analyte" | "unknown_unit" | "not_finite";

export type ConversionVia = "analyte" | "scale" | "marker";

export type ConvertedValue =
  | { ok: true; value: number; via: ConversionVia }
  | { ok: false; reason: ConversionRefusal };

/**
 * A unit the person added to a marker: one of it is `factor` of the marker's
 * own unit. Only meaningful when converting INTO that marker's unit.
 */
export interface MarkerUnitFactor {
  unit: string;
  factor: number;
}

/** The marker's own unit for `unit`, or null when the person added none. */
export function markerUnitFor(
  markerUnits: readonly MarkerUnitFactor[] | null | undefined,
  unit: string,
): MarkerUnitFactor | null {
  if (!markerUnits || markerUnits.length === 0) return null;
  const norm = normaliseLabUnit(unit);
  return (
    markerUnits.find(
      (u) =>
        normaliseLabUnit(u.unit) === norm &&
        Number.isFinite(u.factor) &&
        u.factor > 0,
    ) ?? null
  );
}

export interface ConvertLabValueInput {
  /** Catalog slug or registry key of the marker's analyte; null when it has none. */
  analyteKey: string | null | undefined;
  value: number;
  from: string;
  /** The marker's unit. */
  to: string;
  /** The units the person added to the marker, each with its factor into `to`. */
  markerUnits?: readonly MarkerUnitFactor[] | null;
}

/** `unit` written as one of the entry's own units, by scale where it is not one. */
function intoEntryUnit(
  entry: AnalyteConversion,
  unit: string,
): { entryUnit: string; affine: Affine; shift: number } | null {
  const norm = normaliseLabUnit(unit);
  const direct = ownValue(entry.units, norm);
  if (direct) return { entryUnit: norm, affine: direct, shift: 0 };
  const own = scaleUnitOf(norm);
  if (!own) return null;
  for (const [entryUnit, affine] of Object.entries(entry.units)) {
    const candidate = scaleUnitOf(entryUnit);
    if (candidate && candidate.family === own.family) {
      return { entryUnit, affine, shift: own.exponent - candidate.exponent };
    }
  }
  return null;
}

export function convertLabValue(input: ConvertLabValueInput): ConvertedValue {
  const { analyteKey, value, from, to } = input;
  if (!Number.isFinite(value)) return { ok: false, reason: "not_finite" };

  const fromNorm = normaliseLabUnit(from);
  const toNorm = normaliseLabUnit(to);
  if (fromNorm === toNorm) return { ok: true, value, via: "scale" };

  const own = markerUnitFor(input.markerUnits, fromNorm);
  if (own) {
    const result = value * own.factor;
    return Number.isFinite(result)
      ? { ok: true, value: result, via: "marker" }
      : { ok: false, reason: "not_finite" };
  }

  const a = scaleUnitOf(fromNorm);
  const b = scaleUnitOf(toNorm);
  if (a && b && a.family === b.family) {
    return {
      ok: true,
      value: shiftPowerOfTen(value, a.exponent - b.exponent),
      via: "scale",
    };
  }

  const entry = analyteConversionFor(analyteKey);
  if (!entry) {
    // Both units are real but of different families: it needs an analyte.
    return {
      ok: false,
      reason: a && b ? "unknown_analyte" : "unknown_unit",
    };
  }

  const source = intoEntryUnit(entry, fromNorm);
  const target = intoEntryUnit(entry, toNorm);
  if (!source || !target) return { ok: false, reason: "unknown_unit" };

  const inEntryUnit = shiftPowerOfTen(value, source.shift);
  const hub = source.affine.a * inEntryUnit + source.affine.b;
  const inTargetEntryUnit = (hub - target.affine.b) / target.affine.a;
  // `target.shift` moves the entry's unit to the one asked for: the reverse of
  // the way `from` was moved in.
  const result = shiftPowerOfTen(inTargetEntryUnit, -target.shift);
  return Number.isFinite(result)
    ? { ok: true, value: result, via: "analyte" }
    : { ok: false, reason: "not_finite" };
}

export type ConvertedRange =
  | {
      ok: true;
      low: number | null;
      high: number | null;
      via: ConversionVia;
    }
  | { ok: false; reason: ConversionRefusal };

/**
 * Both bounds of a reference range, or the refusal. An open bound (null) stays
 * open. Every conversion has a positive slope (a marker unit's factor is positive), so the bounds keep their order.
 */
export function convertLabRange(input: {
  analyteKey: string | null | undefined;
  low: number | null;
  high: number | null;
  from: string;
  to: string;
  markerUnits?: readonly MarkerUnitFactor[] | null;
}): ConvertedRange {
  const { analyteKey, from, to, markerUnits } = input;
  const bounds: Array<number | null> = [input.low, input.high];
  const converted: Array<number | null> = [];
  let via: ConversionVia = "scale";
  for (const bound of bounds) {
    if (bound === null) {
      converted.push(null);
      continue;
    }
    const result = convertLabValue({
      analyteKey,
      value: bound,
      from,
      to,
      markerUnits,
    });
    if (!result.ok) return result;
    if (result.via !== "scale") via = result.via;
    converted.push(result.value);
  }
  // A range of nothing but open bounds still has to name a way: the units must
  // convert at all.
  if (input.low === null && input.high === null) {
    const probe = convertLabValue({
      analyteKey,
      value: 1,
      from,
      to,
      markerUnits,
    });
    if (!probe.ok) return probe;
    via = probe.via;
  }
  return { ok: true, low: converted[0], high: converted[1], via };
}

/**
 * Whether the analyte's entry reaches `unit`: the unit is one it lists, or
 * differs from one only by a power of ten. A marker is linked to an analyte only
 * when its own unit passes this, so a marker called "Glucose" tracked in some
 * unit the registry cannot reach is not given a conversion it cannot make.
 */
export function analyteAcceptsUnit(
  analyteKey: string | null | undefined,
  unit: string,
): boolean {
  const entry = analyteConversionFor(analyteKey);
  return (
    entry !== null && intoEntryUnit(entry, normaliseLabUnit(unit)) !== null
  );
}
