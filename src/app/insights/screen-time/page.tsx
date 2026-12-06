"use client";

import { Smartphone } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import { ScreenTimeBreakdown } from "@/components/insights/screen-time/screen-time-breakdown";

/**
 * `/insights/screen-time`.
 *
 * SCREEN_TIME on the generic metric scaffold, one total a day from the
 * Android sync's usage access, with the evening share, the unlocks and the
 * minutes by app category beneath the chart. No band and no verdict, and no
 * manual entry: the figures come from the phone.
 */
export default function InsightsScreenTimePage() {
  return (
    <HealthKitMetricPage
      measurementType="SCREEN_TIME"
      insightMetric="SCREEN_TIME"
      chartKey="screenTime"
      i18nPrefix="insights.screenTime"
      unit="min"
      yAxisUnit="min"
      emptyStateIcon={<Smartphone className="size-6" />}
      emptyStateCtaType={null}
      afterChart={<ScreenTimeBreakdown />}
    />
  );
}
