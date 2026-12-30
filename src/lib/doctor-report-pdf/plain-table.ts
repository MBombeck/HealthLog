/**
 * A titled table in the report's quiet grid: the heading, then the rows.
 * Returns the cursor below the table, or the cursor it was given when there
 * is no row to draw.
 */
import type { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import { PDF_FONT_FAMILY } from "./fonts";
import type { DoctorReportPdfRenderContext } from "./render-context";

/** A line of small print below a table. Returns the cursor under it. */
export function note(
  context: DoctorReportPdfRenderContext,
  y: number,
  text: string,
): number {
  const { doc, margin, pageWidth, ensureSpace } = context;
  doc.setFontSize(8);
  doc.setFont(PDF_FONT_FAMILY, "normal");
  doc.setTextColor(90, 90, 90);
  let cursor = y;
  for (const line of doc.splitTextToSize(text, pageWidth - 2 * margin)) {
    cursor = ensureSpace(cursor, 4);
    doc.text(line, margin, cursor);
    cursor += 3.8;
  }
  doc.setTextColor(30, 30, 30);
  return cursor;
}

export function drawPlainTable(
  context: DoctorReportPdfRenderContext,
  start: number,
  title: string,
  head: string[],
  body: string[][],
  /** What a cut table leaves out, printed under it. */
  belowTable: string | null = null,
): number {
  if (body.length === 0) return start;
  const { doc, margin, tableBottomMargin, ensureSpace } = context;
  const y = ensureSpace(start, 6 + 18);
  doc.setFontSize(14);
  doc.setFont(PDF_FONT_FAMILY, "bold");
  doc.setTextColor(30, 30, 30);
  doc.text(title, margin, y);

  autoTable(doc, {
    startY: y + 6,
    head: [head],
    body,
    theme: "grid",
    styles: {
      fontSize: 9,
      cellPadding: 3,
      textColor: [30, 30, 30],
      lineColor: [200, 200, 200],
      lineWidth: 0.3,
    },
    headStyles: {
      fillColor: [245, 245, 245],
      textColor: [30, 30, 30],
      fontStyle: "bold",
    },
    alternateRowStyles: { fillColor: [252, 252, 252] },
    margin: {
      left: margin,
      right: margin,
      top: margin,
      bottom: tableBottomMargin,
    },
  });
  const end = (doc as jsPDF & { lastAutoTable: { finalY: number } })
    .lastAutoTable.finalY;
  return belowTable === null ? end + 8 : note(context, end + 4, belowTable) + 4;
}
