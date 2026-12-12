"use client";

import { Heart } from "lucide-react";

import { HealthKitMetricPage } from "@/components/insights/healthkit-metric-page";
import { EcgCrossLink } from "@/components/insights/ecg-cross-link";

/**
 * v1.4.32 — `/insights/resting-pulse`.
 *
 * Resting-heart-rate sub-page. Distinct from `/insights/pulse` — Apple
 * Health splits the steady-state daily `restingHeartRate` value from
 * the spot `PULSE` samples logged manually or by Withings. The split
 * here mirrors that distinction so the user has a "daily floor"
 * trend that's not muddied by mid-walk readings.
 */
export default function InsightsRestingHrPage() {
  return (
    <HealthKitMetricPage
      measurementType="RESTING_HEART_RATE"
      statusMetric="RESTING_HEART_RATE"
      insightMetric="RESTING_HEART_RATE"
      chartKey="restingHr"
      chartContext
      i18nPrefix="insights.restingHr"
      explainerMetric="restingHr"
      unit="bpm"
      yAxisUnit="bpm"
      // The resting-pulse target card: its band is a resting percentile, so
      // it is graded against this series, not the raw pulse.
      targetSummarySlug="resting-pulse"
      emptyStateIcon={<Heart className="size-6" />}
      emptyStateCtaType={null}
      // S10 / H1 — device-attributed pointer into the ECG viewer, in the
      // resting-HR context. Self-gates to nothing without recordings.
      afterAssessment={<EcgCrossLink />}
    />
  );
}
