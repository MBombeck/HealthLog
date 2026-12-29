/**
 * The open questions for the visit the report is made for, on the first
 * report page between the person's details and the summary. One group per
 * visit under its day and practice, numbered so the two people in the room
 * can point at one. Draws nothing without an open question. Returns the
 * cursor below it.
 */
import { encounterKindLabelKey } from "@/lib/encounters/kind-label";

import { PDF_FONT_FAMILY } from "./fonts";
import type { DoctorReportPdfRenderContext } from "./render-context";

const LINE = 4.5;
const INDENT = 7;

export function drawVisitQuestions(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { doc, data, t, fmtDate, margin, pageWidth, ensureSpace } = context;
  const visits = data.visitQuestions ?? [];
  if (visits.length === 0) return start;

  // The heading keeps the first visit's line and its first question.
  let y = ensureSpace(start, 5 + 5 + LINE);
  doc.setFontSize(12);
  doc.setFont(PDF_FONT_FAMILY, "bold");
  doc.setTextColor(30, 30, 30);
  doc.text(t("encounters.questions.title"), margin, y);
  y += 5;

  for (const visit of visits) {
    y = ensureSpace(y, 5 + LINE);
    doc.setFontSize(9);
    doc.setFont(PDF_FONT_FAMILY, "bold");
    doc.setTextColor(30, 30, 30);
    const who = visit.practitionerName ?? t(encounterKindLabelKey(visit.kind));
    doc.text(`${fmtDate(visit.occurredAt)}, ${who}`, margin, y);
    y += 5;
    doc.setFont(PDF_FONT_FAMILY, "normal");
    doc.setTextColor(60, 60, 60);
    for (const [index, question] of visit.questions.entries()) {
      const lines = doc.splitTextToSize(
        question,
        pageWidth - 2 * margin - INDENT,
      ) as string[];
      for (const [line, text] of lines.entries()) {
        y = ensureSpace(y, LINE);
        if (line === 0) doc.text(`${index + 1}.`, margin, y);
        doc.text(text, margin + INDENT, y);
        y += LINE;
      }
    }
    y += 2;
  }
  return y + 2;
}
