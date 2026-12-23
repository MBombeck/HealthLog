/**
 * Every structured leaf the person can tick reaches the PDF and the FHIR
 * bundle, or has a written reason why it does not.
 *
 * "Medication list" and "Every logged dose" had a control, a gate and a
 * section on the clinician view, and no reader in the PDF: a report made of
 * the medication list alone was a file without one medication. The guard over
 * the clinician view could not see that. This one takes the same fixtures to
 * the other two formats:
 *
 *   - the marker is in the rendered text when the payload carries the leaf;
 *   - it is not there when the payload does not, so the marker proves the
 *     leaf and not some label the format always prints;
 *   - a leaf without a marker names its reason, and the reason is checked:
 *     its fixture must leave the format unchanged.
 *
 * `Record<StructuredLeafId, …>` makes a new leaf decide here at typecheck.
 */
import { describe, expect, it } from "vitest";

import type { DoctorReportData } from "@/lib/doctor-report-data";
import { renderDoctorReportPdfBytes } from "@/lib/doctor-report-pdf-core";
import { readPdfText } from "@/lib/documents/pdfjs";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  STRUCTURED_LEAF_IDS,
  type StructuredLeafId,
} from "@/lib/report-selection/catalogue";

import { DISPOSITIONS, emptyReport } from "./helpers/report-leaf-fixtures";

const NOW = new Date("2026-01-31T12:00:00.000Z");

type Carried = { marker: string } | { absent: string };

/** What each format prints for the leaf's fixture. */
const FORMATS: Record<StructuredLeafId, { pdf: Carried; fhir: Carried }> = {
  PATIENT_IDENTITY: {
    pdf: { marker: "A. Patient" },
    fhir: { marker: "A. Patient" },
  },
  EMERGENCY: {
    pdf: { marker: "Pacemaker, fitted 2021" },
    fhir: { absent: "The sheet is for a reader in an acute situation." },
  },
  INSURANCE: {
    pdf: { marker: "Sample insurer" },
    fhir: { marker: "Sample insurer" },
  },
  GLUCOSE_PANEL: {
    pdf: { marker: "fasting" },
    fhir: { marker: "Fasting glucose" },
  },
  LAB_RESULTS: { pdf: { marker: "Ferritin" }, fhir: { marker: "Ferritin" } },
  MEDICATION_LIST: {
    pdf: { marker: "Ramipril" },
    fhir: { marker: "MedicationStatement" },
  },
  MEDICATION_ADMINISTRATIONS: {
    pdf: { marker: "Logged doses" },
    fhir: { marker: "MedicationAdministration" },
  },
  MEDICATION_COMPLIANCE: {
    pdf: { marker: "Metformin" },
    fhir: { marker: "71799-1" },
  },
  GLP1_THERAPY: {
    pdf: { marker: "Semaglutide" },
    fhir: {
      absent: "The drug, its doses and the weight ride their own leaves.",
    },
  },
  MEDICATION_EFFECT: {
    pdf: { marker: "Effect-marker drug" },
    fhir: { absent: "A model over the readings, not a finding." },
  },
  WORKOUTS: {
    pdf: { marker: "15.0 km" },
    fhir: { absent: "A summary of the period; the series face has sessions." },
  },
  ALLERGIES: { pdf: { marker: "Penicillin" }, fhir: { marker: "Penicillin" } },
  ILLNESS_EPISODES: {
    pdf: { marker: "Sinusitis" },
    fhir: { marker: "Sinusitis" },
  },
  SEIZURES: {
    pdf: { marker: "Evening cluster type" },
    fhir: { marker: "Seizure diary" },
  },
  VISITS: {
    pdf: { marker: "Palpitations" },
    fhir: {
      absent: "Decided at `buildFhirDocumentBundle`: no visits section.",
    },
  },
  SURGICAL_HISTORY: {
    pdf: { marker: "Meniscus repair" },
    fhir: { absent: "Rides the decision on visits: a procedure is a visit." },
  },
  IMMUNIZATIONS: {
    pdf: { marker: "Seasonal influenza" },
    fhir: { absent: "Decided at `buildFhirDocumentBundle`: no Immunization." },
  },
  IMAGING_EXAMS: {
    pdf: { marker: "Small meniscus tear" },
    fhir: { marker: "Small meniscus tear" },
  },
  FAMILY_HISTORY: {
    pdf: { marker: "Type 2 diabetes" },
    fhir: { marker: "Type 2 diabetes" },
  },
  MOOD: { pdf: { marker: "Mood trajectory" }, fhir: { marker: "ood" } },
  CYCLE: {
    pdf: { marker: "Menstrual cycle" },
    fhir: { marker: "Menstrual cycle" },
  },
  ANAMNESIS: {
    pdf: { marker: "Hypothyroidism" },
    fhir: { marker: "Hypothyroidism" },
  },
};

function payload(leaf: StructuredLeafId): DoctorReportData {
  const disposition = DISPOSITIONS[leaf];
  if (disposition.kind === "rendered") {
    return { ...emptyReport(), ...disposition.data };
  }
  // INSURANCE never reaches a share link; the owner's own export carries it.
  return {
    ...emptyReport(),
    patient: { ...emptyReport().patient, insurerName: "Sample insurer" },
  };
}

async function pdf(data: DoctorReportData): Promise<string> {
  const { t } = getServerTranslator("en");
  return readPdfText(
    renderDoctorReportPdfBytes(data, {
      t,
      locale: "en",
      now: NOW,
      timeFormat: "AUTO",
      dateFormat: "AUTO",
    }),
  );
}

/** The bundle without the identities minted for every build. */
function fhir(data: DoctorReportData): string {
  return JSON.stringify(
    buildFhirDocumentBundle(data, { insuranceNumber: null }, NOW),
  ).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id");
}

describe("every structured leaf reaches the PDF and the bundle, or says why", () => {
  it("reads a plausible catalogue, and prints most of it", () => {
    expect(STRUCTURED_LEAF_IDS.length).toBeGreaterThanOrEqual(22);
    const carried = (format: "pdf" | "fhir") =>
      STRUCTURED_LEAF_IDS.filter((leaf) => "marker" in FORMATS[leaf][format]);
    // The PDF has no exception; a leaf it cannot print must not be offered.
    expect(carried("pdf")).toHaveLength(STRUCTURED_LEAF_IDS.length);
    expect(carried("fhir").length).toBeGreaterThanOrEqual(15);
  });

  for (const leaf of STRUCTURED_LEAF_IDS) {
    it(`PDF: ${leaf}`, async () => {
      const carried = FORMATS[leaf].pdf;
      const [withLeaf, without] = [
        await pdf(payload(leaf)),
        await pdf(emptyReport()),
      ];
      if ("absent" in carried) {
        expect(withLeaf, carried.absent).toBe(without);
        return;
      }
      expect(withLeaf).toContain(carried.marker);
      expect(without).not.toContain(carried.marker);
    });

    it(`FHIR: ${leaf}`, () => {
      const carried = FORMATS[leaf].fhir;
      const [withLeaf, without] = [fhir(payload(leaf)), fhir(emptyReport())];
      if ("absent" in carried) {
        expect(withLeaf, carried.absent).toBe(without);
        return;
      }
      expect(withLeaf).toContain(carried.marker);
      expect(without).not.toContain(carried.marker);
    });
  }
});
