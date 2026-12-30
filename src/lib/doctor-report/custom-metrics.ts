/**
 * The person's own metrics on the doctor report: one row per metric with an
 * entry in the period. The description and the notes are not read. Entries
 * logged in a unit the metric no longer has are left out, as in
 * `readCustomMetrics`.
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

export async function loadReportCustomMetrics(
  userId: string,
  start: Date,
  end: Date,
): Promise<CustomMetricReportRow[] | null> {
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
        min: Math.min(...values),
        max: Math.max(...values),
      },
    ];
  });
  return rows.length > 0 ? rows : null;
}
