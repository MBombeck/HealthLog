/** The unit token and the decimals of a result table's value column. */
import type { MeasurementType } from "@/generated/prisma/client";
import { getUnitForType } from "@/lib/measurements/unit-map";

const UNIT_TOKENS: Readonly<Record<string, string>> = {
  minutes: "min",
};

/**
 * Decimals for an untransformed type whose unit alone decides wrongly: a
 * count of loud-sound events has no fraction. A converted type (a step
 * length, a speed) takes its transform's decimals instead.
 */
const DECIMALS_BY_TYPE: Readonly<Partial<Record<MeasurementType, number>>> = {
  AUDIO_EXPOSURE_EVENT: 0,
};

/** Decimals a value is shown with: the type's own, else by unit. */
export function decimalsForType(type: MeasurementType, unit: string): number {
  return DECIMALS_BY_TYPE[type] ?? decimalsFor(unit);
}

/** Decimals a value is shown with, by unit. */
function decimalsFor(unit: string): number {
  switch (unit) {
    case "mmHg":
    case "bpm":
    case "steps":
    case "kcal":
    case "kJ":
    case "flights":
    case "min":
    case "ms":
    case "m":
    case "dBA":
    case "years":
      return 0;
    default:
      return 1;
  }
}

export function unitTokenFor(type: MeasurementType): string | undefined {
  const raw = getUnitForType(type);
  if (raw === "unknown" || raw === "score") return undefined;
  return UNIT_TOKENS[raw] ?? raw;
}
