/**
 * The ECG recordings as FHIR R4: one `Observation` per recording with the
 * device's own result as its value and the mean heart rate as a component.
 * The strip is not part of it. Document bundle only, like the symptoms.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { categoryConcept, patientRef } from "@/lib/fhir/resources/common";
import { LOINC_SYSTEM } from "@/lib/fhir/loinc-map";
import type { FhirObservation } from "@/lib/fhir/types";
import { ucumQuantity } from "@/lib/fhir/ucum";

const RESULT_TEXT = {
  IRREGULAR: "Device result: atrial fibrillation detected",
  NOT_DETECTED: "Device result: no signs of atrial fibrillation",
  INCONCLUSIVE: "Device result: inconclusive recording",
} as const;

export function ecgObservationsFromReportData(
  data: Pick<DoctorReportData, "ecg">,
): FhirObservation[] {
  return (data.ecg?.recordings ?? []).map((row, i) => ({
    resourceType: "Observation",
    id: `ecg-${i + 1}`,
    status: "final",
    category: [categoryConcept("procedure")],
    code: {
      coding: [{ system: LOINC_SYSTEM, code: "11524-6", display: "EKG study" }],
      text: "ECG recording",
    },
    subject: patientRef,
    effectiveDateTime: row.recordedAt,
    valueString: row.result
      ? RESULT_TEXT[row.result]
      : "The device reported no result",
    ...(row.averageHeartRate === null
      ? {}
      : {
          component: [
            {
              code: {
                coding: [
                  {
                    system: LOINC_SYSTEM,
                    code: "8867-4",
                    display: "Heart rate",
                  },
                ],
              },
              valueQuantity: ucumQuantity(row.averageHeartRate, "/min"),
            },
          ],
        }),
  }));
}
