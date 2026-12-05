"use client";

import type { ComponentType } from "react";

import { TileHeader } from "@/components/insights/tile-header";
import type { useChartOverlayPrefs } from "@/hooks/use-chart-overlay-prefs";
import type {
  ChartRangePoints,
  ComparisonBaseline,
} from "@/lib/dashboard/chart-overlay-prefs";
import { useTranslations } from "@/lib/i18n/context";

import { ChartOverlayControls } from "../chart-overlay-controls";
import { ChartRangeTabs } from "../chart-range-tabs";

/**
 * The chart card's header: one row, the title on the left and the range
 * tabs and the overlay cog on the right, so every chart card in a grid has
 * the same height above its plot. The bucket and comparison chips and the
 * trend's figures are meta beside the title; they hide below `sm`, where
 * the row has no room for them (the range tabs already say which window is
 * shown, the legend names the trend, and the cog still reaches the
 * overlays). Only a title too long to share the row with the controls
 * pushes them onto a second one, and only below `sm`.
 */
export function HealthChartHeader({
  title,
  titleIcon,
  bucketCaption,
  trendInfo,
  compareBaseline,
  hasComparisonData,
  rangePoints,
  onRangeChange,
  overlayPrefs,
  showOverlayControls,
}: {
  title: string;
  titleIcon?: ComponentType<{ className?: string }>;
  bucketCaption: string | null;
  /** One entry per drawn trend ("Weight: -0.2 kg/week"); empty without. */
  trendInfo: readonly string[];
  compareBaseline: ComparisonBaseline;
  hasComparisonData: boolean;
  rangePoints: number;
  onRangeChange: (days: ChartRangePoints) => void;
  overlayPrefs: ReturnType<typeof useChartOverlayPrefs>;
  showOverlayControls: boolean;
}) {
  const { t } = useTranslations();
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
      <div className="flex min-w-0 items-center gap-2 sm:shrink-0">
        {/* With a `titleIcon` (every metric page) the card leads with the
            canonical `<TileHeader>`; the dashboard and ad-hoc mounts keep the
            compact heading. That heading is an `<h2>`: the card is a sibling
            of the other cards in its grid, which name themselves at the
            second level, and one level lower skipped a level under the page
            `<h1>`. */}
        {titleIcon ? (
          <TileHeader icon={titleIcon} title={title} />
        ) : (
          <h2 className="text-sm font-semibold">{title}</h2>
        )}
        {bucketCaption && (
          <span
            data-slot="chart-bucket-caption"
            className="bg-muted/40 text-muted-foreground text-2xs hidden rounded-md px-1.5 py-0.5 font-medium sm:inline-flex"
          >
            {t(bucketCaption)}
          </span>
        )}
        {/* The comparison caption sits beside the bucket chip: "which window"
            and "which overlay" in one glance. The unavailable fallback is
            muted so it does not read as an error. */}
        {compareBaseline !== "none" && hasComparisonData && (
          <span
            className="text-dose-accent bg-dose-accent/10 text-2xs hidden rounded-md border border-current/30 px-1.5 py-0.5 font-medium sm:inline-flex"
            data-slot="chart-compare-caption"
          >
            {t(
              compareBaseline === "lastMonth"
                ? "comparison.captionLastMonth"
                : "comparison.captionLastYear",
            )}
          </span>
        )}
        {compareBaseline !== "none" && !hasComparisonData && (
          <span
            className="text-muted-foreground bg-muted/40 text-2xs hidden rounded-md px-1.5 py-0.5 font-medium tracking-wide sm:inline-flex"
            data-slot="chart-compare-unavailable"
          >
            {t(
              compareBaseline === "lastMonth"
                ? "comparison.unavailable.lastMonth"
                : "comparison.unavailable.lastYear",
            )}
          </span>
        )}
        {/* The page-level target control owns "adjust targets"; the chart
            card stays a read surface. */}
      </div>
      {/* The trend's figures are meta of the header, not a line of their own
          under it: a row there made this card taller than its neighbours.
          The one item that gives way when the row is tight. */}
      {trendInfo.length > 0 ? (
        <span
          data-slot="chart-trend-info"
          title={trendInfo.join("\n")}
          className="text-muted-foreground hidden min-w-0 flex-1 truncate text-xs sm:block"
        >
          {trendInfo.map((line, i) => (
            <span key={line} className={i > 0 ? "ms-3" : undefined}>
              {line}
            </span>
          ))}
        </span>
      ) : null}
      <div
        className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1"
        data-slot="chart-header-controls"
      >
        <ChartRangeTabs value={rangePoints} onChange={onRangeChange} />
        {/* Only a chart bound to a persistent key offers the overlay
            controls; ad-hoc charts keep the clean line. */}
        {showOverlayControls ? (
          <ChartOverlayControls
            prefs={overlayPrefs.prefs}
            onChange={overlayPrefs.setPrefs}
            hasComparisonData={hasComparisonData}
          />
        ) : null}
      </div>
    </div>
  );
}
