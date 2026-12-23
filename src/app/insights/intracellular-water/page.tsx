"use client";

import { Droplet } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";

/**
 * `/insights/intracellular-water`.
 *
 * INTRACELLULAR_WATER sub-page, the body-water page's sibling for the water
 * inside the cells. Reuses the generic HealthKitMetricPage scaffold; the
 * series arrives from the Withings Body Scan, so the empty state carries no
 * manual-entry CTA.
 */
export default function InsightsIntracellularWaterPage() {
  return (
    <HealthKitMetricPage
      measurementType="INTRACELLULAR_WATER"
      insightMetric="INTRACELLULAR_WATER"
      chartKey="intracellularWater"
      i18nPrefix="insights.intracellularWater"
      explainerMetric="intracellularWater"
      emptyStateIcon={<Droplet className="size-6" />}
      emptyStateCtaType={null}
    />
  );
}
