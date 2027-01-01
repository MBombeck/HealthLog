/**
 * The request body the marker form sends.
 *
 * A new marker omits every empty field: the create schema has no "clear",
 * and an omitted field simply stays unset. An edit omits a field that was
 * empty and still is, so it stays as stored, and sends `null` for a field the
 * person emptied: panel, context or a bound that held a value and now holds
 * none is cleared, which an omitted key never did. Only a field that held a
 * value when the form opened can be emptied, so a context the list could not
 * decrypt (shown empty) is never wiped by saving another field.
 *
 * An edit sends the unit only when it changed. A marker with readings asks
 * before a unit change, so a unit sent back unchanged could only trip that
 * check, and did on a marker minted from a text result: its empty unit opens as "no unit",
 * which the box states as the unity, and a rename then read as a unit change.
 * The empty unit and the unity are the same "no unit" here; saving leaves the
 * empty one as it is, so the marker still takes the unit of its first number.
 *
 * A bound that is still as it opened is left out. When the unit changes with
 * the edit, the server converts such a bound with the values, or drops it
 * when the marker had no unit for it to be in. A bound typed anew is in the
 * unit of the one left beside it, or in the new one when it has the range to
 * itself.
 */

import { DIMENSIONLESS_UNIT, markerHasNoUnit } from "@/lib/labs/dimensionless";

export interface BiomarkerFormFields {
  name: string;
  unit: string;
  lower: number | null;
  upper: number | null;
  panel: string;
  context: string;
}

export interface BiomarkerFormInitial {
  unit: string;
  lowerBound: number | null;
  upperBound: number | null;
  panel: string | null;
  context: string | null;
}

export type BiomarkerBody = {
  name: string;
  unit?: string;
  lowerBound?: number | null;
  upperBound?: number | null;
  panel?: string | null;
  context?: string | null;
  numbersUnit?: string;
};

export function buildBiomarkerBody(
  fields: BiomarkerFormFields,
  initial: BiomarkerFormInitial | null,
): BiomarkerBody {
  const panel = fields.panel.trim();
  const context = fields.context.trim();
  const unit = fields.unit.trim();
  const { lower, upper } = fields;
  const body: BiomarkerBody = { name: fields.name.trim() };
  if (!initial || !sameFormUnit(unit, initial.unit)) body.unit = unit;
  // A bound still as it opened is not sent: it may have moved with the unit
  // since the form opened, and a unit change moves or drops it itself.
  if (lower !== (initial?.lowerBound ?? null)) body.lowerBound = lower;
  if (upper !== (initial?.upperBound ?? null)) body.upperBound = upper;
  // The marker may change its unit while the form is open: say what the typed
  // bound is in. A marker without a unit has none to name.
  if (
    initial &&
    !markerHasNoUnit(initial.unit) &&
    !markerHasNoUnit(unit) &&
    (body.lowerBound != null || body.upperBound != null)
  ) {
    const keepsBound =
      (lower !== null && body.lowerBound === undefined) ||
      (upper !== null && body.upperBound === undefined);
    body.numbersUnit = keepsBound ? initial.unit : unit;
  }
  if (panel) body.panel = panel;
  else if (initial?.panel) body.panel = null;
  if (context) body.context = context;
  else if (initial?.context) body.context = null;
  return body;
}

/**
 * The unit an edit opens with. A marker minted from a text result has an
 * empty unit, none chosen yet; it opens as "no unit", like the unity, rather
 * than as a unit still to be typed.
 */
export function formUnit(stored: string): string {
  return markerHasNoUnit(stored) ? DIMENSIONLESS_UNIT : stored;
}

/** Whether the unit the form holds is the one the marker opened with. */
function sameFormUnit(unit: string, initial: string): boolean {
  if (unit === initial.trim()) return true;
  return markerHasNoUnit(unit) && markerHasNoUnit(initial);
}

/**
 * Whether a new unit converts the marker's values. A marker without a unit
 * (empty, or the unity) holds numbers that state none and take the new one
 * unchanged, so the editor shows no note for it. A new marker has no values.
 */
export function unitConverts(existing: { unit: string } | undefined): boolean {
  return existing !== undefined && !markerHasNoUnit(existing.unit);
}
