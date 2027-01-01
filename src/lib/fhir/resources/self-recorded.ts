/**
 * The document-bundle blocks of what the person noted themselves: the
 * resources to push and the Composition section naming them, per block.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import type {
  FhirNarrative,
  FhirReference,
  FhirResource,
} from "@/lib/fhir/types";

import { customMetricObservationsFromReportData } from "./custom-metrics";
import { ecgObservationsFromReportData } from "./ecg";
import { immunizationsFromReportData } from "./immunizations";
import {
  sideEffectCompositionSection,
  sideEffectObservationsFromReportData,
} from "./side-effects";
import { symptomObservationsFromReportData } from "./symptoms";

interface Section {
  title: string;
  text: FhirNarrative;
  entry: FhirReference[];
}

const refsOf = (resources: readonly FhirResource[]): FhirReference[] =>
  resources.map((r) => ({ reference: `${r.resourceType}/${r.id}` }));

/** A section with a one-line narrative, or none without an entry. */
function section(
  title: string,
  narrative: string,
  resources: readonly FhirResource[],
): Section[] {
  if (resources.length === 0) return [];
  return [
    {
      title,
      text: {
        status: "generated",
        div: `<div xmlns="http://www.w3.org/1999/xhtml">${narrative}</div>`,
      },
      entry: refsOf(resources),
    },
  ];
}

export function selfRecordedFhir(
  data: DoctorReportData,
  now: Date,
): {
  resources: FhirResource[];
  sections: Section[];
} {
  const sideEffects = sideEffectObservationsFromReportData(data);
  const symptoms = symptomObservationsFromReportData(data);
  const ecg = ecgObservationsFromReportData(data);
  const customMetrics = customMetricObservationsFromReportData(data);
  const immunizations = immunizationsFromReportData(data, now);
  return {
    resources: [
      ...sideEffects,
      ...symptoms,
      ...ecg,
      ...customMetrics,
      ...immunizations,
    ],
    sections: [
      ...sideEffectCompositionSection(data, refsOf(sideEffects)),
      ...section(
        "Symptoms",
        "Symptoms as the person logged them over the reporting period, with their own severity from 0 (none) to 10 (worst imaginable).",
        symptoms,
      ),
      ...section(
        "ECG recordings",
        "ECG recordings from the person's own device, each with the result the device reported.",
        ecg,
      ),
      ...section(
        "Own metrics",
        "Metrics the person defined themselves, with their own name and unit, over the reporting period.",
        customMetrics,
      ),
      ...section(
        "Vaccinations",
        "Vaccinations given, from the person's own vaccination record.",
        immunizations,
      ),
    ],
  };
}
