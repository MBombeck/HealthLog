import { emergencySheet } from "../doctor-report/emergency-sheet";
import { PDF_FONT_FAMILY } from "./fonts";
import {
  pdfCursorState,
  type DoctorReportPdfCursorState,
  type DoctorReportPdfRenderContext,
} from "./render-context";

/**
 * Page one of the doctor report: the emergency ("Notfalldaten") sheet a
 * clinician reads first in an acute situation.
 *
 * Rendered before the header profile and followed by an explicit page break, so
 * whatever a first responder needs — blood type, allergies, the current drug
 * list, chronic conditions, implants, the advance-directive and organ-donor
 * declarations, who to call — sits alone on the opening page. The rows come
 * from `emergencySheet`, the ones the clinician view shows.
 *
 * The section only renders when `data.emergency` is present; the aggregator
 * returns null unless the EMERGENCY leaf was admitted AND the profile holds
 * something worth surfacing, so the presence check here is the render half of
 * that one gate.
 */
export function buildEmergencyFirstPageSection(
  context: DoctorReportPdfRenderContext,
  state: DoctorReportPdfCursorState,
): DoctorReportPdfCursorState {
  const { doc, data, t, locale, margin, pageWidth, contentMaxY } = context;
  if (!data.emergency) return state;
  const sheet = emergencySheet(data.emergency, t, locale);

  const contentWidth = pageWidth - 2 * margin;
  let y = state.y;

  const ensureRoom = (needed: number) => {
    if (y + needed > contentMaxY) {
      doc.addPage();
      y = margin;
    }
  };

  // Banner: a filled bar so the page reads as the emergency sheet at a glance.
  doc.setFillColor(180, 30, 30);
  doc.rect(margin, y, contentWidth, 12, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.setFont(PDF_FONT_FAMILY, "bold");
  doc.text(t("doctorReport.emergency.title"), margin + 3, y + 8);
  y += 12;

  doc.setTextColor(120, 120, 120);
  doc.setFontSize(8);
  doc.setFont(PDF_FONT_FAMILY, "normal");
  y += 5;
  doc.text(`${t("doctorReport.emergency.subtitle")} ${sheet.asOf}`, margin, y);
  y += 6;

  // A labelled paragraph block: bold label, wrapped body beneath. `emphasise`
  // draws the value darker (blood type, allergies) so it carries.
  const block = (label: string, body: string, emphasise = false) => {
    ensureRoom(5 + 4.8);
    doc.setFontSize(10);
    doc.setFont(PDF_FONT_FAMILY, "bold");
    doc.setTextColor(40, 40, 40);
    doc.text(label, margin, y);
    y += 5;
    doc.setFontSize(emphasise ? 11 : 9.5);
    doc.setFont(PDF_FONT_FAMILY, emphasise ? "bold" : "normal");
    doc.setTextColor(
      emphasise ? 150 : 60,
      emphasise ? 20 : 60,
      emphasise ? 20 : 60,
    );
    for (const wrapped of doc.splitTextToSize(body, contentWidth) as string[]) {
      ensureRoom(4.8);
      doc.text(wrapped, margin, y);
      y += 4.8;
    }
    y += 3;
  };

  // Blood type, allergies, conditions, medications, implants, contacts and the
  // declarations, in the emergency card's own order and words.
  for (const row of sheet.rows) block(row.label, row.value, row.emphasise);

  return pdfCursorState(doc, y);
}
