/**
 * The doctor report's ECG table, right after the imaging exams. Present only
 * when the ECG leaf was chosen and the window holds a recording. The result
 * is the recording device's own.
 */
import { ecgResultLabel } from "@/lib/insights/ecg-classification";

import { drawPlainTable } from "./plain-table";
import type { DoctorReportPdfRenderContext } from "./render-context";

export function drawEcgTable(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { data, t, dateTime } = context;
  const ecg = data.ecg;
  return drawPlainTable(
    context,
    start,
    t("insights.ecg.crossLink.title"),
    [
      t("insights.ecg.meta.recorded"),
      t("insights.ecg.meta.deviceResult"),
      t("insights.ecg.meta.averageHeartRate"),
    ],
    (ecg?.recordings ?? []).map((row) => [
      dateTime(new Date(row.recordedAt)),
      ecgResultLabel(row.result, t) ?? t("insights.ecg.result.none"),
      row.averageHeartRate === null
        ? "—"
        : t("insights.ecg.meta.bpmValue", { bpm: row.averageHeartRate }),
    ]),
    ecg?.truncation
      ? t("doctorReport.sideEffectsShowing", {
          shown: ecg.truncation.included,
          total: ecg.truncation.total,
        })
      : null,
  );
}
