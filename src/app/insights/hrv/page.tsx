"use client";

import { Activity } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import dynamic from "next/dynamic";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { EcgCrossLink } from "@/components/insights/ecg-cross-link";

// The day's readings through the shared chart-runtime boundary, as the pulse
// page loads its intraday chart (one recharts chunk).
const IntradayChart = dynamic(
  () =>
    import("@/components/charts/chart-runtime").then((mod) => ({
      default: mod.IntradayPulseChart,
    })),
  { ssr: false, loading: () => <ChartSkeleton /> },
);

/**
 * v1.4.32 — `/insights/hrv`.
 *
 * Heart-rate variability sub-page. Pairs with the iOS HKQuantityType
 * `heartRateVariabilitySDNN` ingest path; the user typically logs one
 * sample per night during sleep, so the chart is sparse but the
 * weekly trend is the load-bearing signal. Apple Health and Health Connect
 * store SDNN as millisecond `HEART_RATE_VARIABILITY` rows; Oura / Polar /
 * WHOOP / Fitbit / Google Health store nightly RMSSD as `HRV_RMSSD`. The page renders SDNN when present
 * and falls back to the RMSSD series (labelled "RMSSD") otherwise, so a
 * ring / strap user's stored HRV always surfaces. Since iOS 27 an Apple
 * Watch writes both (#1110); with rows of both the page charts each on its
 * own, labelled, because the two are not one measure.
 */
export default function InsightsHrvPage() {
  const { t } = useTranslations();
  const { user } = useAuth();
  return (
    <HealthKitMetricPage
      measurementType="HEART_RATE_VARIABILITY"
      fallbackMeasurementType="HRV_RMSSD"
      fallbackMeasureLabel="RMSSD"
      primaryMeasureLabel="SDNN"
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
      // The day's readings, ten minutes at a time, like the pulse page.
      afterChart={<IntradayChart metric="hrv" userTimezone={user?.timezone} />}
      coachPrefill={t("insights.hrv.coachPrefill")}
      // S10 / H1 — device-attributed pointer into the ECG viewer, in the
      // HRV / heart context. Self-gates to nothing without recordings.
      afterAssessment={<EcgCrossLink />}
    />
  );
}
