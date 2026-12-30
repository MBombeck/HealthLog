"use client";

import {
  holdsGuardianSurfaces,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import type { MedicationEfficacyDTO } from "@/lib/medications/efficacy/build-efficacy";

/** Whether this viewer may repoint the effect view, and has anything to pick. */
export function useMayRetarget(
  options: MedicationEfficacyDTO["overrideOptions"] | undefined,
): boolean {
  const mayRetarget = holdsGuardianSurfaces(useRecordCapabilities());
  return (
    mayRetarget &&
    !!options &&
    options.metrics.length + options.biomarkers.length > 0
  );
}
