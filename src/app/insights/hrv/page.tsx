"use client";

import { Activity } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import dynamic from "next/dynamic";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";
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
  const { user } = useAuth();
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
      // The day's readings, ten minutes at a time, like the pulse page.
      afterChart={<IntradayChart metric="hrv" userTimezone={user?.timezone} />}
      coachPrefill={t("insights.hrv.coachPrefill")}
      // S10 / H1 — device-attributed pointer into the ECG viewer, in the
      // HRV / heart context. Self-gates to nothing without recordings.
      afterAssessment={<EcgCrossLink />}
    />
  );
}
