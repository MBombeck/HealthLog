import { describe, expect, it } from "vitest";

import { computeGlucoseClinicalMetrics } from "@/lib/analytics/glucose-metrics";
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { observationsFromReportData } from "@/lib/fhir/resources";
import type { FhirComposition, FhirObservation } from "@/lib/fhir/types";

const NOW = new Date("2026-05-31T12:00:00.000Z");

/**
 * Noted side effects as FHIR: an Observation each, in a section of their own.
 * Never an `AdverseEvent`, which names a suspected cause.
 */
function report(
  medicationSideEffects: DoctorReportData["medicationSideEffects"],
): DoctorReportData {
  return {
    period: {
      days: 30,
      since: "2026-05-01T00:00:00.000Z",
      start: "2026-05-01T00:00:00.000Z",
      end: "2026-05-31T00:00:00.000Z",
    },
    patient: { name: null, dateOfBirth: null, gender: null, heightCm: null },
    practiceName: null,
    measurements: {},
    stats: {},
    glucoseStats: {},
    glucoseRanges: {},
    glucoseClinical: computeGlucoseClinicalMetrics([], { now: NOW }),
    glucoseUnit: "mg/dL",
    bmi: null,
    compliance: {},
    medications: [],
    mood: null,
    medicationSideEffects,
  };
}

const SECTION: NonNullable<DoctorReportData["medicationSideEffects"]> = {
  medications: [
    {
      id: "m1",
      name: "Ramipril",
      entries: [
        {
          occurredAt: "2026-05-14T18:30:00.000Z",
          entry: "OTHER",
          severity: 2,
          note: "Dry mouth",
          noteUnreadable: false,
        },
        {
          occurredAt: "2026-05-10T08:00:00.000Z",
          entry: "NAUSEA",
          severity: 5,
          note: null,
          noteUnreadable: true,
        },
      ],
    },
  ],
  truncation: { total: 203, included: 200 },
};

function build(section: DoctorReportData["medicationSideEffects"]) {
  const bundle = buildFhirDocumentBundle(
    report(section),
    { insuranceNumber: null },
    NOW,
  );
  const composition = bundle.entry[0]!.resource as FhirComposition;
  return {
    bundle,
    part: composition.section?.find((s) => s.title === "Side effects noted"),
    observations: bundle.entry.filter(
      (e) => e.resource.resourceType === "Observation",
    ),
  };
}

describe("side effects in the FHIR document", () => {
  it("writes one Observation per entry, reachable from its own section", () => {
    const { bundle, part, observations } = build(SECTION);
    expect(observations).toHaveLength(2);
    expect(observations[0]!.resource as FhirObservation).toMatchObject({
      status: "final",
      code: { text: "Other" },
      effectiveDateTime: "2026-05-14T18:30:00.000Z",
      component: [
        { valueInteger: 2 },
        { code: { text: "Medication" }, valueString: "Ramipril" },
      ],
      note: [{ text: "Dry mouth" }],
    });
    expect((observations[1]!.resource as FhirObservation).note).toEqual([
      { text: "A note is recorded but could not be read." },
    ]);
    expect(part?.entry?.map((e) => e.reference)).toEqual(
      observations.map((o) => o.fullUrl),
    );
    expect(part?.text?.div).toContain("200 most recent of 203");
    expect(JSON.stringify(bundle)).not.toContain("AdverseEvent");
  });

  it("leaves section and Observations out without an entry", () => {
    const { part, observations } = build(null);
    expect(part).toBeUndefined();
    expect(observations).toEqual([]);
  });

  it("stays off the REST Observation read", () => {
    expect(observationsFromReportData(report(SECTION))).toEqual([]);
  });
});
