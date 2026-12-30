/**
 * Units that differ only by a power of ten.
 *
 * A pair of units inside one family cannot change the quantity, only the
 * prefix, so it needs no analyte: `mg/L` to `g/dL` is the same for every
 * marker. A pair across families (mass to amount, `mg/dL` to `mmol/L`) is NOT a
 * scale pair, because it needs the analyte's molar mass; those live only in the
 * registry, per analyte.
 *
 * Every unit is stored as its power of ten relative to its family's base unit,
 * computed from the prefix and the volume, not typed.
 */
import { normaliseLabUnit } from "../unit-normalise";

type FamilyName = "mass" | "amount" | "activity" | "count";

const MASS_PREFIX: ReadonlyArray<[string, number]> = [
  ["g", 0],
  ["mg", -3],
  ["µg", -6],
  ["ng", -9],
  ["pg", -12],
];
const AMOUNT_PREFIX: ReadonlyArray<[string, number]> = [
  ["mol", 0],
  ["mmol", -3],
  ["µmol", -6],
  ["nmol", -9],
  ["pmol", -12],
];
/** Litres per volume unit, as a power of ten. */
type Volume = "L" | "dL" | "mL" | "µL";
const VOLUME: Readonly<Record<Volume, number>> = {
  L: 0,
  dL: -1,
  mL: -3,
  µL: -6,
};

/** The mass-concentration units a lab prints, with the volumes they print on. */
const MASS_UNITS: ReadonlyArray<[string, Volume]> = [
  ["g", "L"],
  ["g", "dL"],
  ["mg", "L"],
  ["mg", "dL"],
  ["µg", "L"],
  ["µg", "dL"],
  ["µg", "mL"],
  ["ng", "L"],
  ["ng", "mL"],
  ["ng", "dL"],
  ["pg", "mL"],
];

/** Powers of ten per volume a cell count is printed in. */
const COUNT_POWERS: ReadonlyArray<[number, Volume]> = [
  [6, "L"],
  [9, "L"],
  [12, "L"],
  [3, "mL"],
  [6, "mL"],
  [3, "µL"],
  [6, "µL"],
];

const exponent = (table: ReadonlyArray<[string, number]>, prefix: string) =>
  table.find(([name]) => name === prefix)![1];

/** unit -> [family, power of ten relative to the family's base unit]. */
const SCALE_UNITS: ReadonlyMap<string, readonly [FamilyName, number]> = new Map<
  string,
  readonly [FamilyName, number]
>([
  // Base: g/L.
  ...MASS_UNITS.map(
    ([prefix, volume]) =>
      [
        `${prefix}/${volume}`,
        ["mass", exponent(MASS_PREFIX, prefix) - VOLUME[volume]],
      ] as const,
  ),
  // Base: mol/L.
  ...AMOUNT_PREFIX.map(
    ([prefix, power]) => [`${prefix}/L`, ["amount", power - VOLUME.L]] as const,
  ),
  // Base: IU/L, also printed U/L. `µIU/mL` is `mIU/L`.
  ["IU/L", ["activity", 0]] as const,
  ["U/L", ["activity", 0]] as const,
  ["mIU/L", ["activity", -3]] as const,
  ["µIU/mL", ["activity", -6 - VOLUME.mL]] as const,
  // Base: 1/L. Every blood-count exponent is derived from its power of ten and
  // volume (`10^3/mL` and `10^6/L` are 6; `10^6/mL`, `10^3/µL` and `10^9/L`
  // are 9; `10^6/µL` and `10^12/L` are 12).
  ...COUNT_POWERS.map(
    ([power, volume]) =>
      [`10^${power}/${volume}`, ["count", power - VOLUME[volume]]] as const,
  ),
  ["G/L", ["count", 9 - VOLUME.L]] as const,
  ["T/L", ["count", 12 - VOLUME.L]] as const,
  // The US lab spellings of the same counts: thousands and millions per
  // microlitre, `E` for the power of ten.
  ["x10E3/µL", ["count", 3 - VOLUME.µL]] as const,
  ["10E3/µL", ["count", 3 - VOLUME.µL]] as const,
  ["K/µL", ["count", 3 - VOLUME.µL]] as const,
  ["x10E6/µL", ["count", 6 - VOLUME.µL]] as const,
  ["10E6/µL", ["count", 6 - VOLUME.µL]] as const,
  ["M/µL", ["count", 6 - VOLUME.µL]] as const,
  // A bare count per volume, as German reports print it: `/nL` is 10^9/L and
  // `/pL` is 10^12/L.
  ["/µL", ["count", -VOLUME.µL]] as const,
  ["/nL", ["count", 9]] as const,
  ["/pL", ["count", 12]] as const,
]);

/** A cubic millimetre is a microlitre exactly (1 L = 10^6 mm³). */
const CUBIC_MILLIMETRE = /\/(?:mm³|mm\^?3|cu ?mm|cmm)$/i;
const NANO_OR_PICO_LITRE = /\/([np])l$/i;
/**
 * A count's multiplier written as a word. Only words that mean one number in
 * every language that prints them: German `Tsd.` and `Mio.`, Polish `tys.`
 * and `mln.`, English `thou`, `thousand`, `million`. `mil` is left out on
 * purpose: it is a thousand on Spanish and Portuguese reports and a million on
 * US ones, so a report that prints it is not converted by a guess.
 */
const THOUSAND = /^(?:tsd\.?|tys\.?|thou\.?|thousand) ?\//i;
const MILLION = /^(?:mio\.?|mln\.?|million) ?\//i;

/**
 * Other ways a blood count's unit is printed, in the spelling the table
 * holds: `Tsd./mm³` and `x10^3/µL` read `10^3/µL`. These are different units of the same
 * size, not spellings of one, so they are resolved here and not in
 * `normaliseLabUnit`: the reading is converted by a factor of one and keeps
 * the unit its report printed beside it.
 */
function countSpelling(unit: string): string {
  return unit
    .replace(/^x ?(?=10\^)/i, "")
    .replace(CUBIC_MILLIMETRE, "/µL")
    .replace(
      NANO_OR_PICO_LITRE,
      (_, prefix: string) => `/${prefix.toLowerCase()}L`,
    )
    .replace(THOUSAND, "10^3/")
    .replace(MILLION, "10^6/");
}

export interface ScaleUnit {
  family: FamilyName;
  /** Power of ten of one of this unit, in the family's base unit. */
  exponent: number;
}

/** The family a unit belongs to, or null for a unit that has none. */
export function scaleUnitOf(unit: string): ScaleUnit | null {
  const found = SCALE_UNITS.get(countSpelling(normaliseLabUnit(unit)));
  return found ? { family: found[0], exponent: found[1] } : null;
}

/** Multiply by `10^power`, dividing for a negative power: `10^-3` is not exact. */
export function shiftPowerOfTen(value: number, power: number): number {
  if (power === 0) return value;
  return power > 0 ? value * 10 ** power : value / 10 ** -power;
}
