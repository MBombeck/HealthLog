"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { chartPointDayKey } from "@/components/day/chart-day";
import {
  ChartDayFooter,
  useChartPointDoors,
} from "@/components/day/chart-day-links";
import { useAuth } from "@/hooks/use-auth";
import { useChartOverlayPrefs } from "@/hooks/use-chart-overlay-prefs";
import { useViewportWidth } from "@/hooks/use-viewport-width";
import { axisTickUnitSuffix } from "@/lib/charts/axis-unit";
import { makeBucketLabelFormatters } from "@/lib/charts/bucket-label";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";
import {
  useDateFormatPreference,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

import { ChartDataTable } from "./chart-data-table";
import { DEFAULT_CHART_RANGE } from "./chart-range-tabs";
import { ChartBandOverlay } from "./health-chart/band-overlay";
import { HealthChartFallback } from "./health-chart/chart-fallback";
import { ChartTrendInfo, HealthChartHeader } from "./health-chart/chart-header";
import {
  annotationLayers,
  baselineLayers,
  contextLayers,
  openDayLayers,
  seriesLayers,
  targetZoneLayers,
  verticalMarkerLayers,
} from "./health-chart/chart-layers";
import { makeTooltipContent } from "./health-chart/chart-tooltip-content";
import { ChartLegend, legendSeriesFor } from "./health-chart/chart-legend";
import { useChartContextMarks } from "./health-chart/context-scope";
import {
  axisValueFormatters,
  dayFocusFor,
  getTypeLabel,
  makeDayKeyFormatter,
  pointIndexXAxis,
  valueYAxis,
  resolveAnnotationPositions,
  resolveVerticalMarkerPositions,
} from "./health-chart/series-math";
import type { HealthChartProps } from "./health-chart/types";
import {
  useHealthChartLabels,
  useHealthChartOverlays,
} from "./health-chart/use-health-chart-overlays";
import { seriesColorsFor } from "@/components/measurements/measurement-type-colors";
import { useBmiDivisor } from "./health-chart/use-bmi-divisor";
import { useHealthChartSeries } from "./health-chart/use-health-chart-series";
import { useHealthChartView } from "./health-chart/use-health-chart-view";
import { resolveMiniRangePoints } from "./mini-window";

/**
 * The chart's own box. Mini mode fits the rationale card: tighter padding, no
 * tabs or toggles. An `embedded` mini chart has no box at all; the card it
 * sits in is the frame.
 */
function chartContainerClass(mini: boolean, embedded: boolean): string {
  if (mini && embedded) return "";
  return mini
    ? "bg-card border-border rounded-md border p-2"
    : "bg-card border-border rounded-xl border p-4 md:p-6";
}

/**
 * A metric over time: the line, the overlays a person can switch on (the
 * 7-day average, the trend, the target range, the prior period), reference
 * bands and zones, annotations and event markers, the range tabs, the
 * tooltip, and the days as doors. The parts live in `./health-chart/`: the
 * series read, the derived view, the overlays and labels, the header, the
 * plot layers and the tooltip; this component wires them together.
 *
 * A series takes its measurement family's colour (`seriesColorsFor`), the
 * same on every surface; no caller picks one.
 */
export function HealthChart({
  types,
  title,
  unit,
  yAxisUnit,
  valueMode = "raw",
  yAxisWidth = 76,
  showYAxisUnit = true,
  valueBands,
  targetZones,
  mini = false,
  embedded = false,
  windowOverride,
  compareBaseline = "none",
  chartKey,
  overlayControls = true,
  annotations,
  verticalMarkers,
  userTimezone: userTimezoneProp,
  valueScale = 1,
  valueOffset = 0,
  onVisibleStats,
  titleIcon,
  onDataReady,
  preloadedSeries,
  preloadedCoverageDays,
  showDataTable = false,
  dayLinks = false,
  partOfDay,
  sourceEq,
}: HealthChartProps) {
  const colors = seriesColorsFor(types);
  const { isAuthenticated, user } = useAuth();
  // Never a fixed Berlin: a mount without the prop cuts the profile's days.
  const userTimezone = userTimezoneProp || user?.timezone || DEFAULT_TIMEZONE;
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  // Every timestamp the chart labels encodes a CALENDAR DAY (noon UTC of a
  // profile-zone day key, or a bucket start), so labels render UTC-pinned
  // and the encoded day paints verbatim in every zone (#490); the profile's
  // date order decides how it is spelled (#922). Bucketing still uses the
  // profile zone.
  const dateFormat = useDateFormatPreference();
  const tzFmt = useMemo(
    () => makeBucketLabelFormatters(locale, dateFormat),
    [locale, dateFormat],
  );
  const dayKeyFormatter = useMemo(
    () => makeDayKeyFormatter(userTimezone),
    [userTimezone],
  );
  // A `windowOverride` pins the range (mini mode hides the tabs anyway).
  const initialRangePoints = windowOverride
    ? resolveMiniRangePoints(windowOverride)
    : DEFAULT_CHART_RANGE;
  const [rangePoints, setRangePoints] = useState(initialRangePoints);

  // Overlays and comparison persist per chart; an unbound chart (mini mode,
  // ad-hoc use) gets the clean-line default and skips the layout read.
  const overlayPrefs = useChartOverlayPrefs(chartKey);
  const showTrend = overlayPrefs.prefs.showTrendArrow;
  const showBands = overlayPrefs.prefs.showTargetRange;
  const effectiveCompareBaseline = chartKey
    ? overlayPrefs.prefs.comparisonBaseline
    : compareBaseline;

  // Adopt the persisted range tab once the prefs arrive. Adjusted during
  // render (React's documented escape hatch, not an effect), so the first
  // render that sees the prefs already reflects them; `rangeHydrated` stops a
  // later refetch from stomping a range picked this session. Pinned charts
  // never adopt one.
  const [rangeHydrated, setRangeHydrated] = useState(false);
  if (
    !windowOverride &&
    chartKey &&
    !rangeHydrated &&
    typeof overlayPrefs.prefs.rangePoints === "number"
  ) {
    setRangeHydrated(true);
    setRangePoints(overlayPrefs.prefs.rangePoints);
  }

  // Viewport-aware tick density: 4 to 10 labels, whatever the point count.
  const viewportWidth = useViewportWidth();

  const bmiDivisor = useBmiDivisor(valueMode);

  const { data, isLoading, isError, error, isPlaceholderData, refetch } =
    useHealthChartSeries({
      types,
      valueMode,
      bmiDivisor,
      valueScale,
      valueOffset,
      userTimezone,
      dayKeyFormatter,
      tzFmt,
      rangePoints,
      effectiveCompareBaseline,
      preloadedSeries,
      preloadedCoverageDays,
      enabled: isAuthenticated,
      onDataReady,
      partOfDay,
      sourceEq,
    });

  const {
    visibleSlice,
    chartData,
    visibleStatsByType,
    chartDataWithCompare,
    hasComparisonData,
    activeBucket,
    bucketCaption,
    drawMA,
    yDomain,
    yTicks,
  } = useHealthChartView({
    data,
    rangePoints,
    types,
    userTimezone,
    tzFmt,
    showMA: overlayPrefs.prefs.showTrendIndicator,
    showTrend,
    effectiveCompareBaseline,
    mini,
    isLoading,
    isError,
    onVisibleStats,
  });

  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const overlays = useHealthChartOverlays({
    showBands,
    showTrend,
    valueBands,
    targetZones,
    yDomain,
    chartData,
    types,
    unit,
    valueMode,
    t,
    fmt,
    plotWidth: containerWidth ?? viewportWidth,
  });
  const { visibleBands, visibleTargetZones, trendInfo, personalBaselines } =
    overlays;

  const { useDecimalAxis, formatAxisValue, formatTooltipValue } =
    axisValueFormatters(yDomain, fmt, yTicks);

  const { primaryType, chartAriaLabel, dataTableColumns } =
    useHealthChartLabels({
      types,
      valueMode,
      t,
      fmt,
      chartData,
      chartDataWithCompare,
      visibleStatsByType,
      showDataTable,
      mini,
    });

  // An empty window keeps the card shell and paints "no data in this range"
  // inside it, rather than leaving an unexplained gap.
  const maxPointIndex = Math.max(0, (chartData?.length ?? 1) - 1);

  const annotationPositions = resolveAnnotationPositions(
    annotations,
    chartData,
  );
  const verticalMarkerPositions = resolveVerticalMarkerPositions(
    verticalMarkers,
    chartData,
  );

  // The plot's x range: the margin (8) + the y axis + the axis padding (10)
  // on the left, margin + padding on the right.
  const plotInsetLeft = 8 + yAxisWidth + 10;
  const plotInsetRight = 8 + overlays.rightRoom + 10;
  // The page's context marks (`SubPageShell chartContext`); null draws none.
  const context = useChartContextMarks({
    enabled: !mini,
    points: chartData,
    bucket: activeBucket,
    plotWidth:
      (containerWidth ?? viewportWidth) - plotInsetLeft - plotInsetRight,
  });

  // Each point opens a day (a week or month point its newest logged one).
  const dayLinksActive = dayLinks && !mini && activeBucket === "day";
  const dayLinkSource = chartDataWithCompare ?? chartData;
  const chartDays = useChartPointDoors({
    enabled: dayLinks && !mini,
    points: dayLinkSource ?? [],
    daily: (visibleSlice?.sliced ?? [])
      .filter((point) => types.some((type) => point[type] !== undefined))
      .map((point) => [chartPointDayKey(point.timestamp), point] as const),
    focusFor: (point) =>
      dayFocusFor(point, {
        types,
        title,
        unit,
        valueMode,
        fmt,
        formatTooltipValue,
      }),
  });
  const openDayIndex = chartDays.openIndex;
  const openDayPoint =
    openDayIndex !== undefined ? chartData?.[openDayIndex] : undefined;

  const label = (type: string) => getTypeLabel(type, valueMode, t);
  const legendSeries = legendSeriesFor({
    types,
    colors,
    label,
    showMA: drawMA,
    showTrend,
    t,
  });
  const legend = (
    <ChartLegend
      series={legendSeries}
      marks={context.marks ?? null}
      formatDate={tzFmt.date}
      showCycle={context.showCycle}
      onShowCycleChange={context.setShowCycle}
    />
  );
  const animationsEnabled = !prefersReducedMotion();

  const containerClass = chartContainerClass(mini, embedded);
  // The height reads from `--chart-height` so a mount can override it: 140 px
  // in mini mode, else 240 px, and 280 px from `md` up.
  const chartHeightClass = mini
    ? "h-[var(--chart-height,140px)]"
    : "h-[var(--chart-height,240px)] md:h-[var(--chart-height-md,280px)]";

  return (
    <div className={containerClass} data-slot={mini ? "chart-mini" : undefined}>
      {!mini && (
        <HealthChartHeader
          title={title}
          titleIcon={titleIcon}
          bucketCaption={bucketCaption}
          compareBaseline={effectiveCompareBaseline}
          hasComparisonData={hasComparisonData}
          rangePoints={rangePoints}
          onRangeChange={(days) => {
            setRangeHydrated(true);
            setRangePoints(days);
            // The pick persists per chart, like the overlay toggles, so it
            // survives a remount.
            if (chartKey && !windowOverride) {
              overlayPrefs.setPrefs({
                ...overlayPrefs.prefs,
                rangePoints: days,
              });
            }
          }}
          overlayPrefs={overlayPrefs}
          showOverlayControls={Boolean(chartKey && overlayControls)}
        />
      )}

      {mini && !embedded && (
        <div className="text-muted-foreground text-2xs mb-1 font-medium">
          {title}
        </div>
      )}

      {!mini && showTrend ? <ChartTrendInfo info={trendInfo} /> : null}

      {isLoading || isError || !chartData?.length ? (
        <HealthChartFallback
          state={isLoading ? "loading" : isError ? "error" : "empty"}
          mini={mini}
          heightClass={chartHeightClass}
          dayLinks={dayLinksActive}
          dataTable={showDataTable}
          error={error}
          title={title}
          legend={legend}
          onRetry={() => void refetch()}
        />
      ) : (
        <>
          <div
            // The other half of `keepPreviousData`: while the re-keyed range
            // still fetches, the previous range stays painted but dimmed and
            // inert, so it cannot masquerade as the new one.
            aria-busy={isPlaceholderData}
            className={`relative ${chartHeightClass} transition-opacity ${
              isPlaceholderData ? "pointer-events-none opacity-50" : ""
            }`}
          >
            {visibleBands.length > 0 ? (
              <ChartBandOverlay bands={visibleBands} yAxisWidth={yAxisWidth} />
            ) : null}

            <div
              // A stable hook for the browser suite, rendered by the data
              // branch only, so a check does not depend on Recharts' markup.
              data-slot="chart-plot"
              data-bucket={activeBucket}
              {...chartDays.plotProps}
              className={`relative z-10 h-full touch-pan-y ${chartDays.plotClassName}`}
              role="img"
              aria-label={chartAriaLabel}
            >
              <ResponsiveContainer
                width="100%"
                height="100%"
                onResize={setContainerWidth}
              >
                <ComposedChart
                  data={chartDataWithCompare ?? chartData}
                  margin={{
                    top: 10,
                    right: 8 + overlays.rightRoom,
                    bottom: 8,
                    left: 8,
                  }}
                  accessibilityLayer
                  onClick={chartDays.onChartClick}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="var(--border)"
                    opacity={0.5}
                  />
                  <XAxis
                    {...pointIndexXAxis({
                      chartData,
                      formatDate: tzFmt.date,
                      viewportWidth,
                      containerWidth,
                      yAxisWidth,
                      rightRoom: overlays.rightRoom,
                    })}
                  />
                  <YAxis
                    {...valueYAxis({
                      yAxisWidth,
                      yDomain,
                      yTicks,
                      format: (value) =>
                        formatAxisValue(
                          useDecimalAxis ? value : Math.round(value),
                        ),
                    })}
                    unit={
                      showYAxisUnit
                        ? axisTickUnitSuffix(yAxisUnit ?? unit)
                        : undefined
                    }
                  />
                  {contextLayers(context.marks, yDomain)}
                  {targetZoneLayers(visibleTargetZones, maxPointIndex)}
                  {annotationLayers(annotationPositions, viewportWidth)}
                  {verticalMarkerLayers(verticalMarkerPositions, yDomain)}
                  {openDayLayers(openDayIndex, openDayPoint, types, colors)}
                  {baselineLayers(
                    showTrend,
                    types,
                    colors,
                    personalBaselines,
                    t,
                    overlays.besidePlot,
                  )}
                  <Tooltip
                    filterNull={false}
                    // On a touch screen the tooltip is the way to the day: it
                    // stays where the tap put it and takes taps.
                    {...chartDays.tooltipProps}
                    cursor={{
                      stroke: "var(--muted-foreground)",
                      strokeOpacity: 0.3,
                      strokeDasharray: "3 3",
                    }}
                    content={makeTooltipContent({
                      chartData,
                      dayLinkSource,
                      personalBaselines,
                      compareBaseline: effectiveCompareBaseline,
                      bucketCaption,
                      unit,
                      t,
                      fmt,
                      dateLabelFor: tzFmt.date,
                      formatValue: formatTooltipValue,
                      tooltipAction: chartDays.tooltipAction,
                    })}
                  />
                  {seriesLayers({
                    types,
                    colors,
                    label,
                    t,
                    mini,
                    showBands,
                    showMA: drawMA,
                    showTrend,
                    compareBaseline: effectiveCompareBaseline,
                    hasComparisonData,
                    animationsEnabled,
                  })}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            {/* Under three days in the window: more days fill the trend. */}
            {!mini && (visibleSlice?.sliced.length ?? 0) < 3 ? (
              <p
                className="text-muted-foreground mt-2 text-center text-xs"
                data-slot="chart-sparse-caption"
              >
                {t("charts.sparseDataCaption")}
              </p>
            ) : null}
          </div>
          {chartData ? (
            <ChartDayFooter
              links={{ ...chartDays, active: dayLinksActive }}
              points={chartData}
              insetLeft={plotInsetLeft}
              insetRight={plotInsetRight}
            />
          ) : null}
          {!mini ? legend : null}
          {/* The points the chart just drew, as a table, read from the same
              expression `<ComposedChart data>` is handed. Inside this branch
              on purpose: an empty window shows the empty state and no table. */}
          {showDataTable && !mini && dataTableColumns.length > 0 ? (
            <ChartDataTable
              points={chartDataWithCompare ?? chartData ?? []}
              columns={dataTableColumns}
              unit={unit}
              formatValue={formatTooltipValue}
              formatDate={tzFmt.date}
              bucket={visibleSlice?.bucketType ?? "day"}
              metricLabel={getTypeLabel(primaryType, valueMode, t)}
              dayLinks={dayLinksActive}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
