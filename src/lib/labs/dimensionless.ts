/**
 * The unit of a lab value that has none.
 *
 * A ratio (total cholesterol over HDL, albumin over globulin) or an index
 * (INR) is a number without a unit. It is stored and sent as the UCUM unity
 * `"1"`, never as an empty unit: an empty unit on a numeric reading is what an
 * extraction leaves behind when it dropped the unit, and every write path
 * refuses it for that reason. `"1"` is a choice somebody made on purpose.
 *
 * For every comparison `"1"` is an ordinary unit. It matches only itself, so
 * a reading without a unit is refused under a marker kept in mg/dL and the
 * other way round. Only the display differs: nobody wants "3.6 1", so the
 * helpers below render the unity as nothing beside a value.
 *
 * A marker's unit has one more state: empty. A marker minted from a text
 * result ("negative", "SEE NOTE") has no unit because nothing has chosen one
 * yet, and the first numeric reading gives it its unit, the unity included
 * (`adoptFirstNumericUnit` in `./reading-conversion.ts`). Empty is therefore
 * not a second spelling of `"1"`: the unity refuses a reading in mg/dL, an
 * empty unit takes it. Both hold no number in a unit, so the editor shows
 * both as "no unit" (`markerHasNoUnit`), and the unit lock, which guards the
 * numbers stored under a unit, never fires on either: a unit named later is
 * taken by the numbers the marker already holds, unchanged.
 *
 * Pure and dependency-free.
 */

/** The UCUM unit of a dimensionless quantity. */
export const DIMENSIONLESS_UNIT = "1";

/** Whether a stored or stated unit is the explicit "no unit" choice. */
export function isDimensionlessUnit(unit: string | null | undefined): boolean {
  return typeof unit === "string" && unit.trim() === DIMENSIONLESS_UNIT;
}

/**
 * Whether a marker's unit reads as "no unit" in the editor: the unity, or the
 * empty unit of a marker no number has given a unit yet.
 */
export function markerHasNoUnit(unit: string | null | undefined): boolean {
  return (
    typeof unit === "string" &&
    (unit.trim() === "" || unit.trim() === DIMENSIONLESS_UNIT)
  );
}

/**
 * Whether a reading's empty unit means "not stated" under a marker that has
 * one: a number that arrived without its unit shortly after the marker's
 * changed (`./unit-moved.ts`). It is never read as being in the marker's unit.
 */
export function unitNotStated(
  unit: string,
  marker: { unit: string } | null | undefined,
): boolean {
  return marker != null && unit.trim() === "" && marker.unit.trim() !== "";
}

/**
 * The unit as stored, trimmed, and empty for the unity. For an API field or a
 * machine export; anything a person reads goes through `labUnitDisplay`.
 */
export function labUnitText(unit: string | null | undefined): string {
  if (typeof unit !== "string") return "";
  const trimmed = unit.trim();
  return trimmed === DIMENSIONLESS_UNIT ? "" : trimmed;
}

/** A formatted number followed by its unit, or the number alone. */
export function withLabUnit(
  number: string,
  unit: string | null | undefined,
): string {
  const shown = labUnitDisplay(unit);
  return shown ? `${number} ${shown}` : number;
}

/**
 * The unit where it stands on its own (a column, a marker's subtitle, a
 * sentence naming it): the localised "no unit" label for the unity, the unit
 * itself otherwise.
 */
export function labUnitLabel(
  unit: string | null | undefined,
  t: (key: string) => string,
): string {
  return isDimensionlessUnit(unit) ? t("labs.unit.none") : labUnitDisplay(unit);
}

const SUPERSCRIPT_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/**
 * A unit as a reader sees it: a power of ten typed with a caret ("10^6/µL")
 * reads raised ("10⁶/µL"). Display only; the stored and matched unit keeps
 * the caret, and `normaliseLabUnit` reads both spellings as one unit.
 */
export function labUnitDisplay(unit: string | null | undefined): string {
  return labUnitText(unit).replace(/\^(-?\d+)/g, (_, exp: string) =>
    [...exp]
      .map((c) => (c === "-" ? "⁻" : SUPERSCRIPT_DIGITS.charAt(Number(c))))
      .join(""),
  );
}

/** How the API contract describes a lab unit field. */
export const LAB_UNIT_DESCRIPTION =
  'The unit the value is in, free-form as the report prints it (e.g. `mg/dL`). `"1"`, the UCUM unity, means the value has no unit: a ratio or an index such as INR or cholesterol/HDL. It is an explicit choice and a unit of its own: it matches only `"1"`, so a reading without a unit is refused under a marker kept in a real unit and the other way round. Clients show nothing beside such a value. An empty unit on a numeric value is never read as `"1"`. A stored number has one only when it was sent without a unit shortly after its marker\'s changed (v1.51): show it without a unit, and not on the marker\'s chart.';

/** How the API contract describes a marker's stored unit. */
export const BIOMARKER_UNIT_DESCRIPTION = `${LAB_UNIT_DESCRIPTION} On a marker, an empty unit means none has been chosen yet: the marker was minted from a text result, and its first numeric reading gives it that reading's unit. A \`PUT\` may set a unit on a marker without one (empty or \`"1"\`) even while it holds numbers: they state no unit, so they are stored under the new one unchanged. The range a marker without a unit (empty or \`"1"\`) holds came with none: a \`PUT\` that gives it a real unit clears each bound it does not send.`;
