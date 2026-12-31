/**
 * The person's own metrics as FHIR R4: one `Observation` per metric over the
 * reporting period. Name and unit are the person's words, so neither carries
 * a code. Document bundle only, like the symptoms.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { categoryConcept, patientRef } from "@/lib/fhir/resources/common";
import type { FhirObservation } from "@/lib/fhir/types";
import { roundTo } from "@/lib/stats/central";

export function customMetricObservationsFromReportData(
  data: Pick<DoctorReportData, "customMetrics" | "period">,
): FhirObservation[] {
  return (data.customMetrics ?? []).map((metric, i) => {
    const figure = (text: string, value: number) => ({
      code: { text },
      valueQuantity: {
        value: roundTo(value, metric.decimals ?? 3),
        unit: metric.unit,
      },
    });
    return {
      resourceType: "Observation",
      id: `custom-metric-${i + 1}`,
      status: "final",
      category: [categoryConcept("survey")],
      code: { text: metric.name },
      subject: patientRef,
      effectivePeriod: { start: data.period.start, end: data.period.end },
      component: [
        { code: { text: "Entries" }, valueInteger: metric.count },
        figure("Latest value", metric.latest),
        figure("Average", metric.avg),
        figure("Lowest", metric.min),
        figure("Highest", metric.max),
        { code: { text: "Last entry" }, valueString: metric.latestAt },
      ],
    };
  });
}
