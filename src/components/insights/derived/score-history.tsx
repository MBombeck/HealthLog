"use client";

import { History } from "lucide-react";

import { HealthChartDynamic } from "@/components/charts/health-chart-dynamic";
import { useAuth } from "@/hooks/use-auth";
import type { ChartOverlayKey } from "@/lib/dashboard/chart-overlay-prefs";
import { useTranslations } from "@/lib/i18n/context";
import { RING_GRADIENT, type RingHue } from "./ring-hues";

/**
 * A device's stored score over time (the device recovery block): the full
 * metric chart every measured page carries, with its range tabs (7 / 30 / 90
 * / All) remembered per chart, opening each day from its point. HealthLog's
 * own scores chart on their score page instead (`ScorePage`).
 */

export function ScoreHistoryChart({
  type,
  hue,
  chartKey,
  sourceEq,
}: {
  /** The stored measurement type the score is written as — or, for a strain
   *  score served from the device, the device's own `DAY_STRAIN`. */
  type: "RECOVERY_SCORE" | "STRESS_SCORE" | "STRAIN_SCORE" | "DAY_STRAIN";
  hue: RingHue;
  /** The slot the range tab is remembered under. */
  chartKey: ChartOverlayKey;
  /** One source's rows only: a device's recovery without the proxy. */
  sourceEq?: string;
}) {
  const { t } = useTranslations();
  const { user } = useAuth();
  return (
    <div data-slot="score-history-chart" data-type={type}>
      <HealthChartDynamic
        types={[type]}
        title={t("insights.derived.scores.historyTitle")}
        titleIcon={History}
        colors={[RING_GRADIENT[hue][1]]}
        unit={t("insights.deviceScore.unitScore")}
        userTimezone={user?.timezone}
        chartKey={chartKey}
        overlayControls={false}
        dayLinks
        sourceEq={sourceEq}
      />
    </div>
  );
}
