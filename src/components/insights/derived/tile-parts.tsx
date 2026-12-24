"use client";

import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import { TileHeader } from "@/components/insights/tile-header";
import { TrendTile } from "@/components/ui/trend-tile";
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
 */
export function BuildingTile({
  slot,
  metric,
  state,
  icon,
  title,
  message,
  messageSlot,
  coverage,
}: {
  slot: string;
  metric: string;
  state: string;
  icon: LucideIcon;
  title: string | MetricName;
  message: string;
  messageSlot: string;
  coverage: ComponentProps<typeof CoverageMeter>["coverage"];
}) {
  return (
    <TrendTile
      data-slot={slot}
      data-metric={metric}
      data-state={state}
      className="gap-3"
    >
      <TileHeader icon={icon} title={title} titleAs="h2" reserveLines={2} />
      <p className="text-muted-foreground text-sm" data-slot={messageSlot}>
        {message}
      </p>
      <CoverageMeter coverage={coverage} />
    </TrendTile>
  );
}
