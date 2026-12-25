"use client";

import { useOpenHref } from "@/hooks/use-open-href";
import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Activity, Plus } from "lucide-react";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { TrendCardSkeleton } from "@/components/charts/trend-card-skeleton";
import { TrendHint } from "@/components/charts/trend-hint";
import { DashboardChartCell } from "@/components/dashboard/chart-reveal";
import {
  resolveChartRowPlaceholderCount,
  resolveConfiguredTileCount,
  resolveDashboardFirstPaintGate,
} from "@/components/dashboard/dashboard-gates";
import { dashboardTileHref } from "@/components/dashboard/tile-destinations";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { AuthUser } from "@/hooks/use-auth";
import type { DashboardLayout } from "@/lib/dashboard-layout";
import { useTranslations } from "@/lib/i18n/context";

import { tileGridClass } from "./tile-grid";

import type { ChartEntry } from "./chart-tiles";
import type { StripEntry } from "./strip-tiles";

/**
 * The tile strip and the chart row, with the states around them: the
 * layout-stable silhouettes while the primary read is in flight, and the
 * empty state once it resolved with nothing to show.
 */
export function DashboardTiles({
  lead,
  stripEntries,
  chartEntries,
  chartsRevealed,
  layout,
  primaryLoading,
  floorsPending = false,
  mounted,
  user,
  recordHeightCm,
  canAddMeasurement,
  onAddMeasurement,
}: {
  /**
   * What sits right above the strip (the asks and the score row). Each is
   * a section of the page like the strip and every chart: they render
   * straight into the page root, so one section gap (the root's
   * `space-y-4`, the 16 px between any two cards) stands between all of
   * them.
   */
  lead?: ReactNode;
  stripEntries: StripEntry[];
  chartEntries: ChartEntry[];
  chartsRevealed: boolean;
  layout: DashboardLayout;
  primaryLoading: boolean;
  /** The non-series cards' data floors are still in flight. */
  floorsPending?: boolean;
  mounted: boolean;
  user: AuthUser | null;
  /** The record's height (`recordHeightCm`); undefined while unknown. */
  recordHeightCm: number | null | undefined;
  canAddMeasurement: boolean;
  onAddMeasurement: () => void;
}) {
  const { t } = useTranslations();

  // The skeleton strip reserves the footprint of the tiles the layout
  // configures (tile-capable widgets only), so the strip does not reshuffle
  // when the data lands; an account on the default set shows at most six.
  const configuredTileCount = resolveConfiguredTileCount(layout);
  // While the snapshot is in flight the data-gated charts cannot exist yet;
  // silhouettes for the charts the layout expects hold the page near its
  // final height, and the landing snapshot swaps content instead of growing
  // the page. `mounted &&` pins the hydration render to the server output:
  // the shell's auth read can already carry a height when this boundary
  // replays its first render, and an extra BMI silhouette would mismatch
  // the server HTML (React #418).
  const chartRowPlaceholderCount = primaryLoading
    ? Math.max(
        0,
        resolveChartRowPlaceholderCount(layout, {
          hasHeightCm: mounted && Boolean(recordHeightCm),
        }) - chartEntries.length,
      )
    : 0;
  const { showTileStripSkeleton, showEmptyState } =
    resolveDashboardFirstPaintGate({
      trendCardCount: stripEntries.length,
      chartCount: chartEntries.length,
      configuredTileCount,
      primaryLoading,
      floorsPending,
    });

  // Nothing to show once the read resolved: one call to action into the
  // quick-entry sheet instead of an empty strip under the header.
  if (showEmptyState) {
    const empty = (
      <EmptyState
        icon={<Activity className="size-6" />}
        title={t("dashboard.emptyTitle")}
        action={
          canAddMeasurement ? (
            <Button size="sm" onClick={onAddMeasurement}>
              <Plus className="h-4 w-4" />
              {t("dashboard.emptyAddMeasurement")}
            </Button>
          ) : undefined
        }
      />
    );
    return (
      <>
        {lead}
        {empty}
      </>
    );
  }

  return (
    <>
      {lead}
      {showTileStripSkeleton && (
        <div className="@container">
          <div
            // Mirrors the real grid, keyed off the configured tile count: a
            // strip trimmed to three tiles shows three silhouettes.
            aria-hidden="true"
            data-slot="dashboard-tile-strip-skeleton"
            className={tileGridClass(configuredTileCount)}
          >
            {Array.from({ length: configuredTileCount }).map((_, idx) => (
              <TrendCardSkeleton key={`tile-skeleton-${idx}`} />
            ))}
          </div>
        </div>
      )}
      {stripEntries.length > 0 && (
        <TileStrip entries={stripEntries} user={user} />
      )}
      {chartEntries.map((entry) => (
        <div key={entry.id} className="space-y-2">
          {/* A boundary per chart, so each paints on its own instead of the
              row waiting for the slowest. A gated cell keeps its chart
              mounted (its query fires) but shows the skeleton until the
              shared reveal flips; the trend hint rides inside the cell so it
              appears with its chart. */}
          {entry.revealGated ? (
            <DashboardChartCell revealed={chartsRevealed}>
              <Suspense fallback={<ChartSkeleton />}>{entry.node}</Suspense>
              {entry.count != null ? <TrendHint count={entry.count} /> : null}
            </DashboardChartCell>
          ) : (
            <>
              <Suspense fallback={<ChartSkeleton />}>{entry.node}</Suspense>
              {entry.count != null ? <TrendHint count={entry.count} /> : null}
            </>
          )}
        </div>
      ))}
      {chartRowPlaceholderCount > 0 && (
        <div
          aria-hidden="true"
          data-slot="dashboard-chart-row-skeleton"
          className="space-y-4"
        >
          {Array.from({ length: chartRowPlaceholderCount }).map((_, idx) => (
            <ChartSkeleton key={`chart-row-skeleton-${idx}`} />
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The tile strip: every tile the layout shows, in even rows (`tile-grid.ts`).
 */
function TileStrip({
  entries,
  user,
}: {
  entries: StripEntry[];
  user: AuthUser | null;
}) {
  const openHref = useOpenHref();
  return (
    <div className="@container">
      <div
        // Even rows by tile count (`tile-grid.ts`); `auto-rows-fr` keeps
        // every row on one height so a tile with a callout does not break
        // the baseline. The tiles stand in the saved order.
        // With every tile switched off the strip is not rendered at all.
        className={tileGridClass(entries.length)}
        data-slot="dashboard-tile-strip"
        data-tour-id="dashboard-tile-strip"
        data-tile-count={entries.length}
      >
        {entries.map((entry) => {
          // A layout-stable fallback per tile, so a tile slot that ever
          // suspends previews its shape instead of leaving the cell empty.
          const cell = (
            <Suspense fallback={<TrendCardSkeleton />}>{entry.node}</Suspense>
          );
          // A tile links to its Insights page (gated on that page's
          // module); the link fills the cell and rings on hover and focus.
          const href = openHref(dashboardTileHref(entry.id, user?.modules));
          return href ? (
            <Link
              key={entry.id}
              href={href}
              data-slot="dashboard-tile-link"
              data-tile-id={entry.id}
              className="group focus-visible:ring-ring/50 hover:ring-ring/30 flex min-w-0 rounded-xl transition-[box-shadow] hover:ring-2 focus-visible:ring-2 focus-visible:outline-none"
            >
              {cell}
            </Link>
          ) : (
            <div
              key={entry.id}
              data-tile-id={entry.id}
              className="flex min-w-0"
            >
              {cell}
            </div>
          );
        })}
      </div>
    </div>
  );
}
