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
  const rows = data.customMetrics ?? [];
  const left = data.customMetricsOtherUnit ?? [];
  const listed = new Set(rows.map((metric) => metric.name));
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
    [
      ...rows.map((metric) => {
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
      // Named even when every entry is in another unit, for the line below.
      ...left
        .filter(({ name }) => !listed.has(name))
        .map(({ name }) => [name, "", "", "", "", "0", ""]),
    ],
    left.length === 0
      ? null
      : left
          .map(
            ({ name, count }) =>
              `${name}: ${t("doctorReport.otherUnitEntries", { count })}`,
          )
          .join("\n"),
  );
}
