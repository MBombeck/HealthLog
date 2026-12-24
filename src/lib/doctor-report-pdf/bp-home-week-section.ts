/**
 * The doctor report's blood pressure weeks: the means of each guided week,
 * how many readings stand behind them, and the medicines of those days. The
 * cells come worded from `bp-home-week/report-lines.ts`, the same ones the
 * clinician view shows. Returns the cursor below, or the one it was given
 * when no week touches the period.
 */
import type { jsPDF } from "jspdf";
import autoTable, { type RowInput } from "jspdf-autotable";

import {
  bpWeekCountCell,
  bpWeekMeanCell,
  bpWeekMedicationLines,
  bpWeekPeriodCell,
  bpWeekReferenceLine,
} from "@/lib/bp-home-week/report-lines";

import { PDF_FONT_FAMILY } from "./fonts";
import type { DoctorReportPdfRenderContext } from "./render-context";

export function drawBpHomeWeeks(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { doc, data, t, margin, tableBottomMargin, ensureSpace } = context;
  const weeks = data.bpHomeWeeks ?? [];
  if (weeks.length === 0) return start;

  let y = ensureSpace(start, 5 + 18);
  doc.setFontSize(12);
  doc.setFont(PDF_FONT_FAMILY, "bold");
  doc.setTextColor(30, 30, 30);
  doc.text(t("insights.bpHomeWeek.title"), margin, y);
  y += 5;

  autoTable(doc, {
    startY: y,
    head: [
      [
        t("treatmentSeries.reportColPeriod"),
        t("insights.bpTimeOfDay.part.morning"),
        t("insights.bpTimeOfDay.part.evening"),
        t("insights.bpHomeWeek.overall"),
        t("charts.dataTable.columnReadings"),
      ],
    ],
    body: weeks.flatMap((week): RowInput[] => {
      const medicines = bpWeekMedicationLines(t, week);
      return [
        [
          bpWeekPeriodCell(t, week, context.fmtCalendarDate),
          bpWeekMeanCell(week.summary.morning),
          bpWeekMeanCell(week.summary.evening),
          bpWeekMeanCell(week.summary.overall),
          bpWeekCountCell(t, week),
        ],
        // The medicines of those days, across the week's own row.
        ...(medicines.length > 0
          ? [
              [
                {
                  content: `${t("nav.medications")}: ${medicines.join("; ")}`,
                  colSpan: 5,
                },
              ],
            ]
          : []),
      ];
    }),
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
  y =
    (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable
      .finalY + 5;

  const withReference = weeks.find((week) => week.summary.reference);
  const reference = withReference
    ? bpWeekReferenceLine(t, withReference.summary)
    : null;
  if (reference) {
    y = ensureSpace(y, 4);
    doc.setFontSize(9);
    doc.setFont(PDF_FONT_FAMILY, "normal");
    doc.text(reference, margin, y);
    y += 4;
  }
  return y + 4;
}
