/**
 * What the person wants to ask at the visit this link is for: one numbered
 * list per visit under its day and practice, right after the person's
 * details, where the PDF prints it too.
 *
 * Renders nothing without an open question, unlike the cards around it. The
 * list belongs to one visit on one day, so "nothing recorded" on every other
 * day would say something about the record that is not true.
 *
 * A pure server component: every value renders as escaped React text.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { encounterKindLabelKey } from "@/lib/encounters/kind-label";
import { LeafSection, type LeafScope, type Translate } from "./report-sections";

export function VisitQuestionsSection({
  t,
  report,
  scope,
  fmtDate,
}: {
  t: Translate;
  report: DoctorReportData;
  scope: LeafScope;
  fmtDate: (iso: string) => string;
}) {
  const visits = report.visitQuestions ?? [];
  if (visits.length === 0) return null;

  return (
    <LeafSection
      t={t}
      scope={scope}
      leaves={["VISIT_QUESTIONS"]}
      title={t("encounters.questions.title")}
      empty={false}
    >
      <div className="space-y-4">
        {visits.map((visit) => (
          <div key={visit.occurredAt} className="space-y-1">
            <p className="text-muted-foreground text-sm">
              {fmtDate(visit.occurredAt)},{" "}
              {visit.practitionerName ?? t(encounterKindLabelKey(visit.kind))}
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {visit.questions.map((question, index) => (
                <li key={index} className="break-words whitespace-pre-wrap">
                  {question}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </LeafSection>
  );
}
