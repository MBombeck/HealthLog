"use client";

import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import { TileHeader } from "@/components/insights/tile-header";
import { TrendTile } from "@/components/ui/trend-tile";
import { useTranslations } from "@/lib/i18n/context";
import { resolveTileLayout, type InsightsLayout } from "@/lib/insights-layout";
import { CoverageMeter } from "./coverage-meter";
import { type DerivedBatchRead } from "./use-derived-metric";
import type { MetricName } from "@/lib/measurements/type-label-keys";

/**
 * The pieces every tile of the vitals dashboard shares: the layout
 * visibility check, the still-building tile and
 * the props a tile reads the batch through. Their own module so the
 * dashboard and the "Today so far" tile (`same-time-tile.tsx`) use one copy.
 */

/**
 * `true` when the layout marks this tile id visible (or the layout does not
 * enumerate the id, in which case the tile is always-on). A `null` layout
 * (caller passed none) is treated as everything-visible.
 */
export function tileVisible(
  layout: InsightsLayout | undefined,
  tileId: string,
): boolean {
  if (!layout) return true;
  return resolveTileLayout(layout, tileId).visible;
}

export interface TileProps {
  read: DerivedBatchRead;
  isLoading: boolean;
  /** The headline of a metric tile: its latest reading (`headlineValue`). */
  headline: (type: string) => number | null;
}

/**
 * A tile whose band is still being built: the header, one sentence saying how
 * far the history has come, and the coverage meter. The baseline, same-time
 * and HRV tiles each spelled this out by hand.
 *
 * The sentence and the meter count the same thing, the days of history
 * toward `target`. The coverage the server sends in this state counts one
 * input present of one required, which drew full dots and "1/1" beside
 * "1 of 7 days".
 */
export function BuildingTile({
  slot,
  metric,
  state,
  icon,
  title,
  messageKey,
  messageSlot,
  coverage,
  target,
}: {
  slot: string;
  metric: string;
  state: string;
  icon: LucideIcon;
  title: string | MetricName;
  /** Takes `{count}` (days so far) and `{target}`. */
  messageKey: string;
  messageSlot: string;
  coverage: ComponentProps<typeof CoverageMeter>["coverage"];
  /** The days of history the band needs. */
  target: number;
}) {
  const { t } = useTranslations();
  const days = Math.min(Math.max(0, coverage.historyDays), target);
  return (
    <TrendTile
      data-slot={slot}
      data-metric={metric}
      data-state={state}
      className="gap-3"
    >
      <TileHeader icon={icon} title={title} titleAs="h2" reserveLines={2} />
      <p className="text-muted-foreground text-sm" data-slot={messageSlot}>
        {t(messageKey, { count: coverage.historyDays, target })}
      </p>
      <CoverageMeter
        coverage={{ ...coverage, presentInputs: days, requiredInputs: target }}
        axisLabel={t("insights.derived.coverage.ratioLabel", {
          present: days,
          required: target,
        })}
      />
    </TrendTile>
  );
}
