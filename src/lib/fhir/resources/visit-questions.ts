/**
 * The document's opening section: the open questions of the visit the report
 * is made for, as narrative only. No resource type rides with it. The Bundle
 * leaves visits out on purpose (see `build-bundle.ts`), and a question the
 * person wants to ask is no clinical statement to code.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import type { FhirCompositionSection } from "@/lib/fhir/types";

export function visitQuestionsCompositionSection(
  data: DoctorReportData,
  escape: (value: string) => string,
): FhirCompositionSection[] {
  const visits = data.visitQuestions ?? [];
  if (visits.length === 0) return [];
  const groups = visits.map((visit) => {
    const who = visit.practitionerName ? `, ${visit.practitionerName}` : "";
    const items = visit.questions
      .map((text) => `<li>${escape(text).replace(/\n/g, "<br/>")}</li>`)
      .join("");
    return `<p>${escape(`${visit.day}${who}`)}</p><ol>${items}</ol>`;
  });
  return [
    {
      title: "Questions for the visit",
      text: {
        status: "generated",
        div: `<div xmlns="http://www.w3.org/1999/xhtml">${groups.join("")}</div>`,
      },
    },
  ];
}
