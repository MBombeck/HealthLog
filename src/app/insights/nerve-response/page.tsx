"use client";

import { Activity } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";

/**
 * `/insights/nerve-response`.
 *
 * NERVE_RESPONSE_SCORE sub-page: Withings' Nerve Response Score from the Body
 * Scan's foot electrodes. Reuses the generic HealthKitMetricPage scaffold;
 * the series arrives from the Withings sync, so the empty state carries no
 * manual-entry CTA.
 */
export default function InsightsNerveResponsePage() {
  return (
    <HealthKitMetricPage
      measurementType="NERVE_RESPONSE_SCORE"
      insightMetric="NERVE_RESPONSE_SCORE"
      chartKey="nerveResponseScore"
      i18nPrefix="insights.nerveResponseScore"
      explainerMetric="nerveResponseScore"
      emptyStateIcon={<Activity className="size-6" />}
      emptyStateCtaType={null}
    />
  );
}
