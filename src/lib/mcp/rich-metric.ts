/**
 * A scalar metric the rich MCP reads answer for, and what depends on the
 * record it is read from: the resting-pulse band of the person's age, and the
 * series BMI is computed from.
 */
import { publishedRangeApplies } from "@/lib/analytics/classifications";
import type { MeasurementType } from "@/generated/prisma/client";
import { ADULT_RESTING_PULSE } from "@/lib/analytics/resting-pulse-range";
import { prisma } from "@/lib/db";
import { restingPulseRange } from "@/lib/insights/derived/norms";
import type { MetricNormalRange } from "@/lib/insights/normal-range";
import { storedSeriesFor } from "@/lib/measurements/bmi-read";
import { ageInYears } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

export interface RichMetric {
  /** The DB `MeasurementType` the rollup tier + baseline engine read against. */
  measurementType: MeasurementType;
  /** Human label for the resolved metric (provenance / narration). */
  label: string;
  /** Canonical storage unit. */
  unit: string;
  /** Population reference band, or `null` when no universal band exists. */
  band: MetricNormalRange | null;
  /**
   * Set on a metric read from another series: BMI is the weight series times
   * this (`bmi-read.ts`). Every value read off `measurementType` goes through
   * {@link metricValue} before it is handed on.
   */
  factor?: number;
}

/** A value of the series a metric is read from, as the metric's own. */
export function metricValue(metric: RichMetric, value: number): number {
  return metric.factor === undefined ? value : value * metric.factor;
}

export function metricValueOrNull(
  metric: RichMetric,
  value: number | null,
): number | null {
  return value === null ? null : metricValue(metric, value);
}

/**
 * The band that describes the record's age: a child's resting pulse has its
 * own row, and every other adult range is left out under 18
 * (`publishedRangeApplies`).
 */
export async function withAgeBand(
  userId: string,
  metric: RichMetric,
): Promise<RichMetric> {
  if (metric.band === null) return metric;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true, dateOfBirth: true },
  });
  const age = ageInYears(
    user?.dateOfBirth ?? null,
    user?.timezone ?? DEFAULT_TIMEZONE,
  );
  if (metric.band === ADULT_RESTING_PULSE) {
    return { ...metric, band: restingPulseRange(age) };
  }
  return publishedRangeApplies(metric.measurementType, age)
    ? metric
    : { ...metric, band: null };
}

/** BMI computed from weight wherever the profile has a height. */
export async function withBmiSeries(
  userId: string,
  metric: RichMetric,
): Promise<RichMetric> {
  const { type, factor } = await storedSeriesFor(
    userId,
    metric.measurementType,
  );
  return type === metric.measurementType
    ? metric
    : { ...metric, measurementType: type, factor };
}
