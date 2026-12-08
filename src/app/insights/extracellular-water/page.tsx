"use client";

import { Droplet } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";

/**
 * `/insights/extracellular-water`.
 *
 * EXTRACELLULAR_WATER sub-page, the body-water page's sibling for the water
 * outside the cells. Reuses the generic HealthKitMetricPage scaffold; the
 * series arrives from the Withings Body Scan, so the empty state carries no
 * manual-entry CTA.
 */
export default function InsightsExtracellularWaterPage() {
  return (
    <HealthKitMetricPage
      measurementType="EXTRACELLULAR_WATER"
      insightMetric="EXTRACELLULAR_WATER"
      chartKey="extracellularWater"
      i18nPrefix="insights.extracellularWater"
      explainerMetric="extracellularWater"
      emptyStateIcon={<Droplet className="size-6" />}
      emptyStateCtaType={null}
    />
  );
}
