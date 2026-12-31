/**
 * FHIR vital-sign Observations onto native measurement types, for a Bundle
 * file (`import.ts`) and for the clinical records the phone sends
 * (`src/lib/labs/fhir-import/map-vital.ts`).
 *
 * A closed table, by LOINC code, with the units each code is read in. A
 * vital in any other unit is refused (`unit_mismatch`) rather than guessed:
 * a weight in an unknown unit is worse than a missing one. So is a bound: a
 * value with a comparator ("<90 %") is not one. Blood pressure arrives as the
 * 85354-9 panel with its two components, or as the two codes on their own.
 *
 * A code that names a circumstance the record cannot keep (a standing blood
 * pressure, an estimated weight, the heart rate after exercise) is not here,
 * so it is reported rather than filed as an ordinary reading.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { importValue } from "@/lib/integrations/import-value";
import { ownValue } from "@/lib/own-key";

import { arr, obj, type Json } from "./fields";

type Converter = (value: number) => number;

interface VitalSpec {
  type: MeasurementType;
  units: Record<string, Converter>;
}

const same: Converter = (v) => v;
const PER_MINUTE = {
  "/min": same,
  "{beats}/min": same,
  "beats/min": same,
  "beats/minute": same,
  bpm: same,
  "{breaths}/min": same,
  "breaths/min": same,
};
const PERCENT = { "%": same };
const MMHG = {
  "mm[hg]": same,
  mmhg: same,
  "mm hg": same,
  kpa: (v: number) => v * 7.50061683,
};
const POUND_KG = 0.45359237;
const KILOGRAM = {
  kg: same,
  g: (v: number) => v / 1000,
  "[lb_av]": (v: number) => v * POUND_KG,
  lb: (v: number) => v * POUND_KG,
  lbs: (v: number) => v * POUND_KG,
  "[oz_av]": (v: number) => (v * POUND_KG) / 16,
  oz: (v: number) => (v * POUND_KG) / 16,
};
const fahrenheit: Converter = (v) => ((v - 32) * 5) / 9;
const CELSIUS = {
  cel: same,
  "°c": same,
  c: same,
  degc: same,
  "[degf]": fahrenheit,
  degf: fahrenheit,
  "°f": fahrenheit,
  f: fahrenheit,
};
const TEMPERATURE: VitalSpec = { type: "BODY_TEMPERATURE", units: CELSIUS };

export const VITAL_LOINC: Record<string, VitalSpec> = {
  "29463-7": { type: "WEIGHT", units: KILOGRAM },
  "3141-9": { type: "WEIGHT", units: KILOGRAM },
  "8867-4": { type: "PULSE", units: PER_MINUTE },
  "8889-8": { type: "PULSE", units: PER_MINUTE }, // by pulse oximetry
  "40443-4": { type: "RESTING_HEART_RATE", units: PER_MINUTE },
  "59408-5": { type: "OXYGEN_SATURATION", units: PERCENT },
  "2708-6": { type: "OXYGEN_SATURATION", units: PERCENT },
  "9279-1": { type: "RESPIRATORY_RATE", units: PER_MINUTE },
  "8310-5": TEMPERATURE,
  "8331-1": TEMPERATURE, // oral
  "8332-9": TEMPERATURE, // rectal
  "8328-7": TEMPERATURE, // axillary
  "8333-7": TEMPERATURE, // tympanic
  "39156-5": {
    type: "BODY_MASS_INDEX",
    units: { "kg/m2": same, "kg/m^2": same },
  },
  "41982-0": { type: "BODY_FAT", units: PERCENT },
  "8480-6": { type: "BLOOD_PRESSURE_SYS", units: MMHG },
  "8462-4": { type: "BLOOD_PRESSURE_DIA", units: MMHG },
  // Sitting is how the unqualified codes are taken.
  "8459-0": { type: "BLOOD_PRESSURE_SYS", units: MMHG },
  "8453-3": { type: "BLOOD_PRESSURE_DIA", units: MMHG },
  // By a cuff, not a line in the artery.
  "76534-7": { type: "BLOOD_PRESSURE_SYS", units: MMHG },
  "76535-4": { type: "BLOOD_PRESSURE_DIA", units: MMHG },
};

export const BP_PANEL_CODES = new Set(["85354-9", "55284-4"]);

/**
 * The two identifiers FHIR R4 gives the LOINC code system: its canonical URI
 * and its HL7 OID. A coding system is compared whole, never by substring, so
 * `http://evil.example/loinc.org` is a foreign system, not LOINC.
 */
const LOINC_SYSTEMS: ReadonlySet<string> = new Set([
  "http://loinc.org",
  "urn:oid:2.16.840.1.113883.6.1",
]);

/** The LOINC codes a CodeableConcept carries. */
export function loincCodes(concept: unknown): string[] {
  if (!concept || typeof concept !== "object") return [];
  const coding = (concept as { coding?: unknown }).coding;
  if (!Array.isArray(coding)) return [];
  const out: string[] = [];
  for (const c of coding) {
    if (!c || typeof c !== "object") continue;
    const { system, code } = c as { system?: unknown; code?: unknown };
    if (typeof code !== "string") continue;
    if (typeof system === "string" && !LOINC_SYSTEMS.has(system)) continue;
    out.push(code.trim());
  }
  return out;
}

export type VitalValueReason =
  "no_value" | "unit_mismatch" | "unsupported_value";

/** A Quantity's value in one of `units`, or a reason it has none. */
export function vitalValue(
  units: Record<string, Converter>,
  quantity: unknown,
): { value: number } | { reason: VitalValueReason } {
  if (!quantity || typeof quantity !== "object") return { reason: "no_value" };
  const q = quantity as {
    value?: unknown;
    code?: unknown;
    unit?: unknown;
    comparator?: unknown;
  };
  if (typeof q.value !== "number" || !Number.isFinite(q.value)) {
    return { reason: "no_value" };
  }
  if (q.comparator != null) return { reason: "unsupported_value" };
  const { value } = q;
  const converted = (raw: unknown) => {
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    const convert = ownValue(units, raw.trim().toLowerCase());
    return convert ? importValue(convert(value)) : null;
  };
  // The code decides and the printed unit stands in for a missing one; where
  // the two disagree, nothing says which is right.
  const byCode = converted(q.code);
  const byUnit = converted(q.unit);
  const read = byCode === undefined ? byUnit : byCode;
  if (read == null || (byUnit != null && byUnit !== read)) {
    return { reason: "unit_mismatch" };
  }
  return { value: read };
}

/** One value an Observation states, under the LOINC code it states it by. */
export interface VitalReading {
  type: MeasurementType;
  value: number;
  code: string;
}

/**
 * What a vital-sign Observation states: a value, or the two halves of a blood
 * pressure panel. A panel's other components (a mean pressure) are left out;
 * one that states a half twice with two values says neither.
 */
export function vitalReadings(
  resource: Json,
): VitalReading[] | { reason: VitalValueReason | "unsupported_vital" } {
  const codes = loincCodes(resource.code);
  if (codes.some((c) => BP_PANEL_CODES.has(c))) {
    const halves: VitalReading[] = [];
    for (const component of arr(resource.component)) {
      const c = obj(component);
      const code = loincCodes(c?.code).find((x) => ownValue(VITAL_LOINC, x));
      if (!c || !code) continue;
      const spec = ownValue(VITAL_LOINC, code)!;
      const value = vitalValue(spec.units, c.valueQuantity);
      if ("reason" in value) return value;
      const known = halves.find((half) => half.type === spec.type);
      if (known && known.value !== value.value) {
        return { reason: "unsupported_value" };
      }
      if (known) continue;
      halves.push({ type: spec.type, value: value.value, code });
    }
    return halves.length > 0 ? halves : { reason: "no_value" };
  }
  const code = codes.find((c) => ownValue(VITAL_LOINC, c));
  if (!code) return { reason: "unsupported_vital" };
  const spec = ownValue(VITAL_LOINC, code)!;
  const value = vitalValue(spec.units, resource.valueQuantity);
  if ("reason" in value) return value;
  return [{ type: spec.type, value: value.value, code }];
}

const INCH_CM = 2.54;
/** Body height: standing, measured, lying (an infant's length). */
const HEIGHT_CODES = new Set(["8302-2", "3137-7", "8306-3"]);
const CENTIMETRE = {
  cm: same,
  m: (v: number) => v * 100,
  "[in_i]": (v: number) => v * INCH_CM,
  "[in_us]": (v: number) => v * INCH_CM,
  in: (v: number) => v * INCH_CM,
};

/** The body height an Observation states, or null when it states none. */
export function heightReading(
  resource: Json,
): { value: number } | { reason: VitalValueReason } | null {
  if (!loincCodes(resource.code).some((c) => HEIGHT_CODES.has(c))) return null;
  return vitalValue(CENTIMETRE, resource.valueQuantity);
}
