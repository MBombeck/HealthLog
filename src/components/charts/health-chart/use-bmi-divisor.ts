"use client";

import { useRecordHeight } from "@/hooks/use-record-height";
import { heightSquaredM2 } from "@/lib/analytics/classifications";

/**
 * The BMI view's divisor: the height of the record on screen
 * (`useRecordHeight`), in metres, squared. No height, no BMI.
 */
export function useBmiDivisor(
  valueMode: "raw" | "bmi" | undefined,
): number | null {
  const { heightCm } = useRecordHeight({ enabled: valueMode === "bmi" });
  if (valueMode !== "bmi") return null;
  return heightCm ? heightSquaredM2(heightCm) : null;
}
