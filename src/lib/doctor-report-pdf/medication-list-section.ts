/**
 * The doctor report's two medication tables that stand on their own leaf: the
 * medication list (MEDICATION_LIST) and the log of recorded doses
 * (MEDICATION_ADMINISTRATIONS). They hang on their own data and never on the
 * adherence table, which holds only medications with an expected dose and can
 * be withheld by itself. Rows and wording are shared with the clinician view
 * (`doctor-report/medication-lines.ts`). Same calm register as the tables
 * around them. Each returns the cursor below its table, or the cursor it was
 * given when there is nothing to draw.
 */
import type { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import { dateOnlyAtNoonUtc } from "@/lib/tz/date-only";

import {
  loggedDoseText,
  medicationDoseText,
  medicationStateText,
  recentLoggedDoses,
} from "../doctor-report/medication-lines";
import { formatRecordedNumber } from "../format/recorded-number";
import { PDF_FONT_FAMILY } from "./fonts";
import type { DoctorReportPdfRenderContext } from "./render-context";

function drawTable(
  context: DoctorReportPdfRenderContext,
  y: number,
  head: string[],
  body: string[][],
): number {
  const { doc, margin, tableBottomMargin } = context;
  autoTable(doc, {
    startY: y,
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
  return (
    (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable
      .finalY + 8
  );
}

function drawHeading(
  { doc, margin }: DoctorReportPdfRenderContext,
  y: number,
  text: string,
): number {
  doc.setFontSize(14);
  doc.setFont(PDF_FONT_FAMILY, "bold");
  doc.setTextColor(30, 30, 30);
  doc.text(text, margin, y);
  return y + 6;
}

/**
 * Every medication of the period with its dose and when it was taken: one
 * line per course inside the window, then how it stood at the window's end.
 */
export function drawMedicationList(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { data, t, locale, fmtDate, ensureSpace } = context;
  if (data.medications.length === 0) return start;

  const day = (key: string) => fmtDate(dateOnlyAtNoonUtc(key).toISOString());
  const rows = data.medications.map((med) => [
    med.name,
    medicationDoseText(med, t, locale) ?? "—",
    [
      ...(med.courses ?? []).map((c) =>
        c.endsOn
          ? t("doctorReport.courseRange", {
              start: day(c.startsOn),
              end: day(c.endsOn),
            })
          : t("doctorReport.courseSince", { start: day(c.startsOn) }),
      ),
      medicationStateText(med, t, fmtDate),
    ]
      .filter(Boolean)
      .join("\n") || "—",
  ]);

  const y = drawHeading(
    context,
    ensureSpace(start, 6 + 18),
    t("reportSelection.leafMedicationList"),
  );
  return drawTable(
    context,
    y,
    [
      t("doctorReport.colMedication"),
      t("doctorReport.colGlp1Dose"),
      t("treatmentSeries.reportColPeriod"),
    ],
    rows,
  );
}

/** The most recent logged doses, with a count of what the cut left out. */
export function drawDoseLog(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { doc, data, t, locale, num, dateTime, margin, ensureSpace } = context;
  const { shown, total } = recentLoggedDoses(data);
  if (shown.length === 0) return start;

  let y = drawHeading(
    context,
    ensureSpace(start, 6 + 6 + 18),
    t("clinicianView.doses.title"),
  );
  if (shown.length < total) {
    doc.setFontSize(9);
    doc.setFont(PDF_FONT_FAMILY, "normal");
    doc.text(
      t("clinicianView.doses.showing", { shown: shown.length, total }),
      margin,
      y,
    );
    y += 6;
  }
  return drawTable(
    context,
    y,
    [
      t("doctorReport.colGlp1Date"),
      t("doctorReport.colMedication"),
      t("doctorReport.colGlp1Dose"),
    ],
    shown.map((dose) => [
      dateTime(new Date(dose.effectiveAt)),
      dose.medicationName,
      loggedDoseText(dose, t, locale, (n) => formatRecordedNumber(n, num)),
    ]),
  );
}
