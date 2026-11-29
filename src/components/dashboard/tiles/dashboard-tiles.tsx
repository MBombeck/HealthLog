"use client";

import {
  Suspense,
  useId,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { Activity, ChevronDown, Plus } from "lucide-react";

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
import { cn } from "@/lib/utils";

import { ONE_ROW_GRID, oneRowItemClass, oneRowToggleClass } from "./one-row";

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
  mounted,
  user,
  canAddMeasurement,
  onAddMeasurement,
}: {
  /**
   * What sits right above the strip on its gutter (the asks and the score
   * row), so the three rows read as one grid.
   */
  lead?: ReactNode;
  stripEntries: StripEntry[];
  chartEntries: ChartEntry[];
  chartsRevealed: boolean;
  layout: DashboardLayout;
  primaryLoading: boolean;
  mounted: boolean;
  user: AuthUser | null;
  canAddMeasurement: boolean;
  onAddMeasurement: () => void;
}) {
  const { t } = useTranslations();
  const { expanded, toggleExpanded } = useTilesExpanded(user?.id);

  // The skeleton strip reserves the footprint of the tiles the layout
  // configures (tile-capable widgets only), so the
  // strip does not reshuffle when the data lands.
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
          hasHeightCm: mounted && Boolean(user?.heightCm),
        }) - chartEntries.length,
      )
    : 0;
  const { showTileStripSkeleton, showEmptyState } =
    resolveDashboardFirstPaintGate({
      trendCardCount: stripEntries.length,
      chartCount: chartEntries.length,
      configuredTileCount,
      primaryLoading,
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
    return lead ? (
      <div className="flex flex-col gap-3">
        {lead}
        {empty}
      </div>
    ) : (
      empty
    );
  }

  return (
    <>
      <div className="flex flex-col gap-3 empty:hidden">
        {lead}
        {showTileStripSkeleton && (
          <div className="@container">
            <div
              // Mirrors the real grid track, keyed off the configured tile
              // count: a strip trimmed to three tiles shows three silhouettes.
              aria-hidden="true"
              data-slot="dashboard-tile-strip-skeleton"
              className={ONE_ROW_GRID}
            >
              {Array.from({ length: configuredTileCount }).map((_, idx) => (
                <TrendCardSkeleton
                  key={`tile-skeleton-${idx}`}
                  className={expanded ? undefined : oneRowItemClass(idx)}
                />
              ))}
            </div>
          </div>
        )}
        {stripEntries.length > 0 && (
          <TileStrip
            entries={stripEntries}
            expanded={expanded}
            onToggle={toggleExpanded}
            user={user}
          />
        )}
      </div>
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
          className="space-y-6"
        >
          {Array.from({ length: chartRowPlaceholderCount }).map((_, idx) => (
            <ChartSkeleton key={`chart-row-skeleton-${idx}`} />
          ))}
        </div>
      )}
    </>
  );
}

const TILES_EXPANDED_KEY = "healthlog:dashboard-tiles-expanded";

function readTilesExpanded(userId: string): boolean {
  try {
    return (
      window.localStorage.getItem(`${TILES_EXPANDED_KEY}:${userId}`) === "1"
    );
  } catch {
    return false;
  }
}

function writeTilesExpanded(userId: string, open: boolean) {
  try {
    const key = `${TILES_EXPANDED_KEY}:${userId}`;
    if (open) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // Unwritable storage: nothing is remembered.
  }
}

/** The stored choice changes only through this tab's own click. */
const noSubscription = () => () => {};

/**
 * "All values": closed unless this browser opened it, per account, in
 * `localStorage`. The layout's `tilesExpanded` is the iPhone app's own
 * choice; a phone shows two tiles a row, so its answer says nothing about a
 * wide screen and the web neither reads nor writes it.
 */
function useTilesExpanded(userId: string | undefined) {
  // The click, which holds for this visit even when storage cannot.
  const [local, setLocal] = useState<boolean | null>(null);
  const stored = useSyncExternalStore(
    noSubscription,
    () => (userId ? readTilesExpanded(userId) : false),
    () => false,
  );
  const expanded = local ?? stored;
  const toggleExpanded = () => {
    const open = !expanded;
    setLocal(open);
    if (userId) writeTilesExpanded(userId, open);
  };
  return { expanded, toggleExpanded };
}

/**
 * The tile strip: one row while closed (`one-row.ts`), every tile while
 * open, and the "All values" switch below it while something does not fit.
 */
function TileStrip({
  entries,
  expanded,
  onToggle,
  user,
}: {
  entries: StripEntry[];
  expanded: boolean;
  onToggle: () => void;
  user: AuthUser | null;
}) {
  const { t } = useTranslations();
  const stripId = useId();
  const toggleClass = oneRowToggleClass(entries.length);
  return (
    <div className="@container">
      <div
        // One grid track for every breakpoint: `auto-fit` with an 11 rem
        // floor, and `auto-rows-fr` keeps every row on one height so a
        // tile with a callout does not break the baseline. Closed, only
        // the tiles that fit one row show (`one-row.ts`): pinned first,
        // then the ones with something to say. With every tile switched
        // off the strip is not rendered at all.
        id={stripId}
        className={ONE_ROW_GRID}
        data-slot="dashboard-tile-strip"
        data-tour-id="dashboard-tile-strip"
        data-tile-count={entries.length}
        data-expanded={expanded ? "true" : "false"}
      >
        {entries.map((entry, index) => {
          const rowClass = expanded ? "" : oneRowItemClass(index);
          // A layout-stable fallback per tile, so a tile slot that ever
          // suspends previews its shape instead of leaving the cell empty.
          const cell = (
            <Suspense fallback={<TrendCardSkeleton />}>{entry.node}</Suspense>
          );
          // A tile links to its Insights page (gated on that page's
          // module); the link fills the cell and rings on hover and focus.
          const href = dashboardTileHref(entry.id, user?.modules);
          return href ? (
            <Link
              key={entry.id}
              href={href}
              data-slot="dashboard-tile-link"
              data-tile-id={entry.id}
              className={cn(
                "group focus-visible:ring-ring/50 hover:ring-ring/30 flex min-w-0 rounded-xl transition-[box-shadow] hover:ring-2 focus-visible:ring-2 focus-visible:outline-none",
                rowClass,
              )}
            >
              {cell}
            </Link>
          ) : (
            <div
              key={entry.id}
              data-tile-id={entry.id}
              className={cn("flex min-w-0", rowClass)}
            >
              {cell}
            </div>
          );
        })}
      </div>
      {toggleClass !== null && (
        // Not the shared `Disclosure`: a `<details>` holds its content
        // inside itself, and these tiles stay in the one grid above,
        // where the row's own tiles already sit. Same look: label, a
        // chevron that turns, a 44 px row on a phone.
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={stripId}
          onClick={onToggle}
          data-slot="dashboard-tiles-toggle"
          className={cn(
            "focus-visible:ring-ring/50 mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium outline-none focus-visible:ring-[3px] sm:min-h-9",
            toggleClass,
          )}
        >
          {t("dashboard.tilesAll")}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 transition-transform motion-reduce:transition-none",
              expanded && "rotate-180",
            )}
          />
        </button>
      )}
    </div>
  );
}
