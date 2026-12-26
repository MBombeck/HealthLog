/**
 * Noted side effects as FHIR R4: one `Observation` per entry, in a section of
 * their own. The entry's name is `code.text`, how strong it felt and the
 * medication it was filed under are components, the person's words the note.
 *
 * Not `AdverseEvent`: that resource names a suspected cause, and the record
 * only says what was noted and when. Document bundle only; the REST
 * `Observation` read does not carry them.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { categoryConcept, patientRef } from "@/lib/fhir/resources/common";
import type {
  FhirNarrative,
  FhirObservation,
  FhirReference,
} from "@/lib/fhir/types";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { sideEffectEntryLabel } from "@/lib/medications/side-effects/resolve-taxonomy";

type Report = Pick<DoctorReportData, "medicationSideEffects">;

export function sideEffectObservationsFromReportData(
  data: Report,
): FhirObservation[] {
  // The bundle's texts are English throughout, whoever exports it.
  const { t } = getServerTranslator("en");
  const entries = (data.medicationSideEffects?.medications ?? []).flatMap(
    (medication) =>
      medication.entries.map((entry) => ({ ...entry, name: medication.name })),
  );
  return entries.map((entry, i) => {
    const note = entry.noteUnreadable
      ? "A note is recorded but could not be read."
      : entry.note;
    return {
      resourceType: "Observation",
      id: `side-effect-${i + 1}`,
      status: "final",
      category: [categoryConcept("survey")],
      code: { text: sideEffectEntryLabel(entry.entry, t) },
      subject: patientRef,
      effectiveDateTime: entry.occurredAt,
      component: [
        {
          code: { text: "Severity as chosen by the person (1 to 5)" },
          valueInteger: entry.severity,
        },
        { code: { text: "Medication" }, valueString: entry.name },
      ],
      ...(note ? { note: [{ text: note }] } : {}),
    };
  });
}

export function sideEffectCompositionSection(
  data: Report,
  entry: FhirReference[],
): Array<{ title: string; text: FhirNarrative; entry: FhirReference[] }> {
  if (entry.length === 0) return [];
  const cut = data.medicationSideEffects?.truncation;
  return [
    {
      title: "Side effects noted",
      text: {
        status: "generated",
        div:
          '<div xmlns="http://www.w3.org/1999/xhtml">Entries as noted per medication, with the person\'s own severity from 1 (mild) to 5 (very severe).' +
          (cut
            ? ` The ${cut.included} most recent of ${cut.total} entries.`
            : "") +
          "</div>",
      },
      entry,
    },
  ];
}
