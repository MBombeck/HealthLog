"use client";

import { Activity } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import { useTranslations } from "@/lib/i18n/context";
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";
import { EcgCrossLink } from "@/components/insights/ecg-cross-link";

/**
 * v1.4.32 — `/insights/hrv`.
 *
 * Heart-rate variability sub-page. HRV is stored as two measures that are
 * never combined: RMSSD (`HRV_RMSSD`, Garmin, Oura, Polar, WHOOP, Fitbit,
 * Google Health) and SDNN (`HEART_RATE_VARIABILITY`, Apple Health, Health
 * Connect). The page follows the one HRV rule (`hrv-measure.ts`): RMSSD leads
 * whenever there is any, SDNN only without; the summary, the source link and
 * the assessment describe the measure that leads, and with readings of both
 * the other one gets a chart of its own beneath. Every series is titled with
 * its measure.
 */
export default function InsightsHrvPage() {
  const { t } = useTranslations();
  return (
    <HealthKitMetricPage
      measurementType={HRV_MEASURES[0]}
      fallbackMeasurementType={HRV_MEASURES[1]}
      statusMetric="HEART_RATE_VARIABILITY"
      insightMetric="HEART_RATE_VARIABILITY"
      chartKey="hrv"
      chartContext
      i18nPrefix="insights.hrv"
      explainerMetric="hrv"
      unit="ms"
      yAxisUnit="ms"
      emptyStateIcon={<Activity className="size-6" />}
      emptyStateCtaType={null}
      coachPrefill={t("insights.hrv.coachPrefill")}
      // S10 / H1 — device-attributed pointer into the ECG viewer, in the
      // HRV / heart context. Self-gates to nothing without recordings.
      afterAssessment={<EcgCrossLink />}
    />
  );
}
