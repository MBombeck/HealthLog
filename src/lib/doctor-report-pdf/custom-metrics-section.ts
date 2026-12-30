/**
 * The doctor report's table of the person's own metrics. Present only when
 * their leaf was chosen and the period holds an entry.
 */
import { formatMetricValue } from "@/lib/custom-metrics/format-value";

import { drawPlainTable } from "./plain-table";
import type { DoctorReportPdfRenderContext } from "./render-context";

export function drawCustomMetricsTable(
  context: DoctorReportPdfRenderContext,
  start: number,
): number {
  const { data, t, num, fmtDate } = context;
  return drawPlainTable(
    context,
    start,
    t("customMetrics.sectionTitle"),
    [
      t("doctorReport.colParameter"),
      t("doctorReport.colCurrent"),
      t("doctorReport.colAvgPeriod"),
      t("doctorReport.colMin"),
      t("doctorReport.colMax"),
      t("doctorReport.colN"),
      t("doctorReport.symptomsColLast"),
    ],
    (data.customMetrics ?? []).map((metric) => {
      const value = (n: number) => formatMetricValue(n, metric.decimals, num);
      return [
        `${metric.name} (${metric.unit})`,
        value(metric.latest),
        value(metric.avg),
        value(metric.min),
        value(metric.max),
        String(metric.count),
        fmtDate(metric.latestAt),
      ];
    }),
  );
}
