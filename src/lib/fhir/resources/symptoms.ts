/**
 * The person's own symptoms as FHIR R4: one `Observation` per symptom over the
 * reporting period, in a section of their own. The name is `code.text` (a
 * person's own word has no code), the figures are components.
 *
 * Not `Condition`: a symptom logged now and then is not a problem on the
 * problem list. Document bundle only, like the side effects.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { categoryConcept, patientRef } from "@/lib/fhir/resources/common";
import type { FhirObservation } from "@/lib/fhir/types";
import { roundTo } from "@/lib/stats/central";

export function symptomObservationsFromReportData(
  data: Pick<DoctorReportData, "symptoms" | "period">,
): FhirObservation[] {
  return (data.symptoms ?? []).map((symptom, i) => ({
    resourceType: "Observation",
    id: `symptom-${i + 1}`,
    status: "final",
    category: [categoryConcept("survey")],
    code: { text: symptom.label ?? "Unreadable symptom" },
    subject: patientRef,
    effectivePeriod: { start: data.period.start, end: data.period.end },
    component: [
      { code: { text: "Entries" }, valueInteger: symptom.count },
      { code: { text: "Days with an entry" }, valueInteger: symptom.days },
      {
        code: { text: "Average severity (0 to 10)" },
        valueQuantity: { value: roundTo(symptom.avgIntensity, 1) },
      },
      {
        code: { text: "Highest severity (0 to 10)" },
        valueInteger: symptom.maxIntensity,
      },
      { code: { text: "Last entry" }, valueString: symptom.lastOccurredAt },
    ],
  }));
}
