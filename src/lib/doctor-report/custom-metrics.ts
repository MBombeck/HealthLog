/**
 * The person's own metrics on the doctor report: one row per metric with an
 * entry in the period. The description and the notes are not read. Entries
 * logged in another unit than the metric has now are left out, as in
 * `readCustomMetrics`, and counted, so the report says that they exist.
 */
import { readCustomMetrics } from "@/lib/custom-metrics/day-values";
import { mean } from "@/lib/stats/central";

export interface CustomMetricReportRow {
  name: string;
  unit: string;
  /** Decimal places the person fixed; null shows up to three. */
  decimals: number | null;
  count: number;
  latest: number;
  latestAt: string;
  avg: number;
  min: number;
  max: number;
}

/** What a metric's figures leave out. */
export interface CustomMetricOtherUnitRow {
  name: string;
  count: number;
}

export interface CustomMetricReport {
  customMetrics: CustomMetricReportRow[] | null;
  customMetricsOtherUnit: CustomMetricOtherUnitRow[] | null;
}

export async function loadReportCustomMetrics(
  userId: string,
  start: Date,
  end: Date,
): Promise<CustomMetricReport> {
  const metrics = await readCustomMetrics({
    userId,
    from: start,
    // The report's period includes its last instant.
    to: new Date(end.getTime() + 1),
  });
  const rows = metrics.flatMap(({ name, unit, decimals, entries }) => {
    const latest = entries.at(-1);
    if (!latest) return [];
    const values = entries.map((entry) => entry.value);
    return [
      {
        name,
        unit,
        decimals,
        count: entries.length,
        latest: latest.value,
        latestAt: latest.measuredAt.toISOString(),
        avg: mean(values) ?? latest.value,
        // Folded, not spread: a long record has more entries than a call
        // takes arguments.
        min: values.reduce((a, b) => Math.min(a, b)),
        max: values.reduce((a, b) => Math.max(a, b)),
      },
    ];
  });
  const left = metrics.flatMap(({ name, otherUnit }) =>
    otherUnit > 0 ? [{ name, count: otherUnit }] : [],
  );
  return {
    customMetrics: rows.length > 0 ? rows : null,
    customMetricsOtherUnit: left.length > 0 ? left : null,
  };
}
