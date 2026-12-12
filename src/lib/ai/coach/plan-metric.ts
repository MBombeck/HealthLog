/**
 * A Coach plan's `metric` is a short key the model writes (`WEIGHT`, `SLEEP`,
 * `BLOOD_PRESSURE`, …), not a closed enum. This maps the keys HealthLog can
 * read to a measurement series, the English label the Coach's memory block
 * uses, and the message key a screen shows. Pure, so the plans page can use
 * it as well as the server.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import {
  HRV_MEASURE_DISPLAY_NAME,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

export interface ResolvedPlanMetric {
  type: MeasurementType;
  /** Short English label for the Coach's memory block. */
  label: string;
  /** The measurement's name in the reader's language. */
  labelKey: string;
}

/**
 * An HRV plan names HRV, not one of its two measures: the series is the
 * account's HRV measure (`hrv-measure.ts`), which the caller reads.
 */
const HRV_PLAN = "HRV";

interface PlanMetricEntry {
  series: MeasurementType | typeof HRV_PLAN;
  label: string;
  labelKey: string;
}

function planMetricEntry(metric: string): PlanMetricEntry | null {
  const m = metric
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  switch (m) {
    case "WEIGHT":
      return {
        series: "WEIGHT",
        label: "weight",
        labelKey: "measurements.typeWeight",
      };
    case "SLEEP":
    case "SLEEP_DURATION":
      return {
        series: "SLEEP_DURATION",
        label: "sleep",
        labelKey: "measurements.typeSleep",
      };
    case "BLOOD_PRESSURE":
    case "BLOOD_PRESSURE_SYS":
    case "SYSTOLIC":
      return {
        series: "BLOOD_PRESSURE_SYS",
        label: "systolic",
        labelKey: "measurements.typeBloodPressure",
      };
    case "STEPS":
    case "ACTIVITY_STEPS":
      return {
        series: "ACTIVITY_STEPS",
        label: "steps",
        labelKey: "measurements.typeSteps",
      };
    case "GLUCOSE":
    case "BLOOD_GLUCOSE":
      return {
        series: "BLOOD_GLUCOSE",
        label: "glucose",
        labelKey: "measurements.typeBloodGlucose",
      };
    case "PULSE":
    case "RESTING_HEART_RATE":
      return {
        series: "RESTING_HEART_RATE",
        label: "resting heart rate",
        labelKey: "measurements.typeRestingHeartRate",
      };
    case "HRV":
    case "HEART_RATE_VARIABILITY":
      return { series: HRV_PLAN, label: "HRV", labelKey: "insights.hrv.title" };
    default:
      return null;
  }
}

/** Whether a plan's metric is HRV, whose series is the account's measure. */
export function isHrvPlanMetric(metric: string): boolean {
  return planMetricEntry(metric)?.series === HRV_PLAN;
}

/**
 * The series behind a plan's metric, or `null` for a metric HealthLog does not
 * read (a screen then shows the key as written). An HRV plan reads
 * `hrvMeasure`, the account's HRV measure, and is `null` without one.
 */
export function resolvePlanMetric(
  metric: string,
  hrvMeasure: HrvMeasure | null,
): ResolvedPlanMetric | null {
  const entry = planMetricEntry(metric);
  if (!entry) return null;
  if (entry.series !== HRV_PLAN) {
    return { type: entry.series, label: entry.label, labelKey: entry.labelKey };
  }
  if (!hrvMeasure) return null;
  return {
    type: hrvMeasure,
    label: HRV_MEASURE_DISPLAY_NAME[hrvMeasure],
    labelKey: entry.labelKey,
  };
}

/**
 * A plan's or reminder's metric in the reader's language; a key HealthLog
 * does not read shows as written.
 */
export function planMetricLabel(
  metric: string,
  t: (key: string) => string,
): string {
  const entry = planMetricEntry(metric);
  return entry ? t(entry.labelKey) : metric;
}
