"use client";

import { Wind } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import dynamic from "next/dynamic";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { buildOxygenSaturationBands } from "@/lib/analytics/value-bands";
import { useOwnTargetRange } from "@/lib/queries/use-own-target-range";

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
 * v1.4.32 — `/insights/oxygen`.
 *
 * Oxygen-saturation (SpO₂) sub-page. Canonical storage is percent
 * (0..100); the chart axis runs 85..100 because clinical normal is
 * 95..100 and the 85 floor leaves room for nightly dips without
 * compressing the trend. Withings ScanWatch + Apple Watch both
 * report SpO₂; the v1.4.25 source-priority picker keeps the surface
 * deduped.
 *
 * The shaded zone follows the person's own SpO₂ target when they set one on
 * `/targets`, and the clinical bands otherwise.
 */
export default function InsightsOxygenSaturationPage() {
  const { t } = useTranslations();
  const { user } = useAuth();
  const ownRange = useOwnTargetRange("OXYGEN_SATURATION");
  return (
    <HealthKitMetricPage
      measurementType="OXYGEN_SATURATION"
      statusMetric="OXYGEN_SATURATION"
      insightMetric="OXYGEN_SATURATION"
      chartKey="oxygenSaturation"
      i18nPrefix="insights.oxygenSaturation"
      explainerMetric="oxygenSaturation"
      unit="%"
      yAxisUnit="%"
      // The clinical shading (hypoxia floor < 90 %, watch zone to 95 %,
      // normal above), or the person's own band when they set one.
      valueBands={buildOxygenSaturationBands(ownRange)}
      emptyStateIcon={<Wind className="size-6" />}
      emptyStateCtaType={null}
      captureType="OXYGEN_SATURATION"
      // The day's readings, ten minutes at a time, like the pulse page.
      afterChart={<IntradayChart metric="spo2" userTimezone={user?.timezone} />}
      coachPrefill={t("insights.oxygenSaturation.coachPrefill")}
    />
  );
}
