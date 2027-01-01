"use client";

/**
 * v1.28 — the "Wirkung" target chart. Recharts consumer, so it is exported
 * through `chart-runtime` and loaded via `next/dynamic` at the call site (the
 * one-shared-chunk rule). Renders the target series over a span around the
 * medication's start with:
 *   - a faint population reference band (context, never a goal line),
 *   - shaded pause bands,
 *   - a vertical start marker + quiet dose-change markers,
 *   - the target line,
 *   - a faint adherence lane on a hidden right axis.
 * Strictly descriptive — no colour-coded verdict, no "good/bad" zones.
 */
import { useMemo } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceArea,
  ReferenceDot,
} from "recharts";
import { makeBucketLabelFormatters } from "@/lib/charts/bucket-label";
import { useDateFormatPreference, useTranslations } from "@/lib/i18n/context";
import { axisUnitSuffix } from "@/lib/charts/axis-unit";
import {
  RichChartTooltip,
  type RichTooltipRow,
} from "@/components/charts/chart-tooltip";
import { ChartDataTable } from "@/components/charts/chart-data-table";
import {
  ChartDayFooter,
  OPEN_DAY_LINE,
  dayAnchor,
  useChartDayLinks,
} from "@/components/day/chart-day-links";
import { statedOrInstantDayKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

export interface EfficacyChartTarget {
  label: string;
  unit: string | null;
  referenceBand: { low: number; high: number } | null;
  series: { t: string; value: number }[];
}

export interface EfficacyChartProps {
  target: EfficacyChartTarget;
  startMs: number | null;
  doseChanges: { at: string; label: string }[];
  pauses: { from: string; to: string | null }[];
  adherence: { date: string; rate: number }[];
  timezone: string;
  startLabel: string;
  adherenceLabel: string;
  typicalRangeLabel: string;
  /**
   * "absolute" plots the raw target values on the target's own unit;
   * "percent" reindexes the series to a percentage of a start-anchored
   * baseline and hides the (now meaningless) population reference band.
   */
  mode?: "absolute" | "percent";
}

const toMs = (iso: string): number => Date.parse(iso);

/**
 * Padded data-range domain for the target axis, computed from the currently
 * displayed series (never the reference band) so a real trend fills the plot
 * instead of compressing against a zero-based axis. The band may clip.
 */
function paddedDomain(values: number[]): [number, number] {
  if (values.length === 0) return [0, 1];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [min - 1, max + 1];
  const pad = Math.max((max - min) * 0.12, 1);
  return [Math.floor(min - pad), Math.ceil(max + pad)];
}

export function EfficacyChart({
  target,
  startMs,
  doseChanges,
  pauses,
  adherence,
  timezone,
  startLabel,
  adherenceLabel,
  typicalRangeLabel,
  mode = "absolute",
}: EfficacyChartProps) {
  const { locale } = useTranslations();
  // Issue #922 — the axis ticks and the tooltip label follow the profile's
  // date order. A label names a calendar day (`dayLabel` below), so the
  // formatter is the one that reads day keys and no zone.
  const dateFormat = useDateFormatPreference();
  const fmt = useMemo(
    () => makeBucketLabelFormatters(locale, dateFormat),
    [locale, dateFormat],
  );

  const seriesData = useMemo(
    () =>
      target.series
        .map((p) => ({ t: toMs(p.t), at: p.t, value: p.value }))
        .filter((p) => Number.isFinite(p.t))
        .sort((a, b) => a.t - b.t),
    [target.series],
  );
  const adherenceData = useMemo(
    () =>
      adherence
        .map((p) => ({ t: toMs(p.date), rate: p.rate }))
        .filter((p) => Number.isFinite(p.t))
        .sort((a, b) => a.t - b.t),
    [adherence],
  );

  const domain = useMemo<[number, number] | null>(() => {
    const xs = [
      ...seriesData.map((p) => p.t),
      ...adherenceData.map((p) => p.t),
    ];
    if (xs.length === 0) return null;
    return [Math.min(...xs), Math.max(...xs)];
  }, [seriesData, adherenceData]);

  // The plotted target series. In "percent" mode each point is reindexed to a
  // percentage of the baseline value at/nearest the start (first point when
  // the start is unknown), so a small relative trend reads at full scale.
  const displaySeries = useMemo(() => {
    if (mode !== "percent" || seriesData.length === 0) return seriesData;
    const baselinePoint =
      startMs === null
        ? seriesData[0]
        : seriesData.reduce((best, p) =>
            Math.abs(p.t - startMs) < Math.abs(best.t - startMs) ? p : best,
          );
    const baseline = baselinePoint.value;
    // A zero/non-finite baseline can't anchor a ratio; leave the series
    // untouched rather than emit Infinity/NaN (target values are ~never 0).
    if (!Number.isFinite(baseline) || baseline === 0) return seriesData;
    return seriesData.map((p) => ({
      ...p,
      value: Math.round((p.value / baseline) * 1000) / 10,
    }));
  }, [seriesData, mode, startMs]);

  const targetDomain = useMemo(
    () => paddedDomain(displaySeries.map((p) => p.value)),
    [displaySeries],
  );

  // v1.42 — each value of the target series opens its day, through the doors
  // every day-linked chart has. The series and the adherence lane are two
  // `<Line data>` arrays on one time axis, so a click is placed by its x
  // value, not by an index into the chart's data. A metric's point is a
  // calendar day, a lab's the instant of its draw.
  const seriesDays = displaySeries.map((p) =>
    statedOrInstantDayKey(p.at, timezone),
  );
  const chartDays = useChartDayLinks({
    enabled: displaySeries.length > 0,
    days: seriesDays,
    focusFor: (index) => {
      const point = displaySeries[index];
      if (!point) return null;
      return {
        label: target.label,
        value:
          mode === "percent"
            ? fmt.percent(point.value / 100)
            : fmt.number(point.value),
        unit: mode === "percent" ? undefined : (target.unit ?? undefined),
      };
    },
    indexOfClick: (state) => {
      const x = Number(state.activeLabel);
      if (!Number.isFinite(x)) return null;
      const at = displaySeries.findIndex((p) => p.t === x);
      return at === -1 ? null : at;
    },
  });
  const openPoint =
    chartDays.openIndex !== undefined
      ? displaySeries[chartDays.openIndex]
      : undefined;

  if (seriesData.length === 0 || !domain) return null;

  // A position on the axis is the day of the series point standing there; a
  // dose or a tick between points is an instant, read in the person's zone.
  const dayLabel = (ms: number) => {
    const at = displaySeries.findIndex((p) => p.t === ms);
    return fmt.date(
      at === -1 ? userDayKey(new Date(ms), timezone) : seriesDays[at]!,
    );
  };

  const unitSuffix = mode === "percent" ? "%" : target.unit;

  // An open pause runs to the chart's right edge (the latest datum); using the
  // domain max keeps the render pure (no `Date.now()` in the render body).
  const rightEdge = domain[1];
  return (
    <div>
      <div
        className={`touch-pan-y ${chartDays.plotClassName}`}
        data-slot="chart-plot"
        {...chartDays.plotProps}
      >
        <ResponsiveContainer width="100%" height={220}>
          <LineChart
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
            onClick={chartDays.onChartClick}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--border)"
              opacity={0.5}
            />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={domain}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              tickFormatter={dayLabel}
            />
            <YAxis
              yAxisId="target"
              domain={targetDomain}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              tickLine={false}
              axisLine={false}
              width={axisUnitSuffix(unitSuffix) ? 72 : 40}
              unit={axisUnitSuffix(unitSuffix)}
            />
            <YAxis
              yAxisId="adherence"
              orientation="right"
              domain={[0, 100]}
              hide
            />

            {/* Population reference band — faint context, labelled "typical
              range", explicitly NOT a target line. Hidden in percent mode:
              an absolute band is meaningless once the series is normalized. */}
            {mode === "absolute" && target.referenceBand ? (
              <ReferenceArea
                yAxisId="target"
                y1={target.referenceBand.low}
                y2={target.referenceBand.high}
                fill="var(--muted-foreground)"
                fillOpacity={0.08}
                stroke="none"
                label={{
                  value: typicalRangeLabel,
                  position: "insideTopLeft",
                  fill: "var(--muted-foreground)",
                  fontSize: 10,
                }}
              />
            ) : null}

            {/* Shaded pause bands. An open pause runs to now. */}
            {pauses.map((p, i) => (
              <ReferenceArea
                key={`pause-${i}`}
                yAxisId="target"
                x1={toMs(p.from)}
                x2={p.to ? toMs(p.to) : rightEdge}
                fill="var(--foreground)"
                fillOpacity={0.06}
                stroke="none"
              />
            ))}

            {/* Adherence lane — faint, hidden right axis. */}
            <Line
              yAxisId="adherence"
              data={adherenceData}
              dataKey="rate"
              name={adherenceLabel}
              type="stepAfter"
              stroke="var(--chart-4)"
              strokeWidth={1.5}
              strokeOpacity={0.5}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />

            {/* The target series. */}
            <Line
              yAxisId="target"
              data={displaySeries}
              dataKey="value"
              name={target.label}
              type="monotone"
              stroke="var(--chart-1)"
              strokeWidth={2}
              dot={{ r: 2, fill: "var(--chart-1)" }}
              activeDot={{ r: 4 }}
              connectNulls
              isAnimationActive={false}
            />

            {/* Start marker. */}
            {startMs !== null ? (
              <ReferenceLine
                yAxisId="target"
                x={startMs}
                stroke="var(--primary)"
                strokeWidth={1.5}
                label={{
                  value: startLabel,
                  position: "insideTopRight",
                  fill: "var(--foreground)",
                  fontSize: 10,
                }}
              />
            ) : null}

            {/* Dose-change markers — quiet, dashed. */}
            {doseChanges.map((d, i) => (
              <ReferenceLine
                key={`dose-${i}`}
                yAxisId="target"
                x={toMs(d.at)}
                stroke="var(--muted-foreground)"
                strokeDasharray="4 4"
                strokeOpacity={0.6}
              />
            ))}

            {/* The open day: the dashed line every chart draws through it,
              and a ring on its value, which keeps it apart from the quiet
              dose-change lines. */}
            {openPoint ? (
              <ReferenceLine
                yAxisId="target"
                x={openPoint.t}
                {...OPEN_DAY_LINE}
              />
            ) : null}
            {openPoint ? (
              <ReferenceDot
                yAxisId="target"
                x={openPoint.t}
                y={openPoint.value}
                r={6.5}
                fill="var(--card)"
                stroke="var(--chart-1)"
                strokeWidth={2.5}
                ifOverflow="discard"
              />
            ) : null}

            <Tooltip
              {...chartDays.tooltipProps}
              content={(props) => {
                const payload = props.payload as unknown as
                  | ReadonlyArray<{
                      name?: string;
                      value?: number;
                      color?: string;
                      payload?: { t: number };
                    }>
                  | undefined;
                if (!props.active || !payload || payload.length === 0) {
                  return <RichChartTooltip active={false} rows={[]} />;
                }
                const x = payload[0]?.payload?.t;
                const rows: RichTooltipRow[] = payload
                  .filter((item) => typeof item.value === "number")
                  .map((item) => {
                    const num = Number(item.value);
                    const value =
                      item.name === adherenceLabel
                        ? fmt.percent(Math.round(num) / 100)
                        : mode === "percent"
                          ? fmt.percent(num / 100)
                          : `${fmt.number(num)}${target.unit ? ` ${target.unit}` : ""}`;
                    return {
                      name: String(item.name ?? ""),
                      value,
                      color: item.color ?? "var(--chart-1)",
                    };
                  });
                const index =
                  typeof x === "number"
                    ? displaySeries.findIndex((p) => p.t === x)
                    : -1;
                return (
                  <RichChartTooltip
                    active
                    label={typeof x === "number" ? dayLabel(x) : ""}
                    rows={rows}
                    action={chartDays.tooltipAction(
                      index === -1 ? undefined : index,
                    )}
                  />
                );
              }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ChartDayFooter
        links={chartDays}
        // The axis spans the series and the adherence lane together.
        points={[{ timestamp: domain[0] }, { timestamp: domain[1] }]}
        axis="time"
        // The y axis (40) on the left, the margin (8) on the right.
        insetLeft={40}
        insetRight={8}
      />
      {/* The keyboard and screen-reader way to a day: the plot opens days on
          a click or a tap only. Each row stands at its day's anchor, the
          calendar day the plot's own door opens. */}
      {chartDays.active ? (
        <ChartDataTable
          points={displaySeries.map((point, index) => ({
            date: seriesDays[index]!,
            timestamp: dayAnchor(seriesDays[index]!),
            value: point.value,
          }))}
          columns={[{ key: "value", label: target.label }]}
          unit={unitSuffix ?? undefined}
          formatValue={(value) => fmt.number(value)}
          formatDate={fmt.date}
          bucket="day"
          metricLabel={target.label}
          dayLinks
        />
      ) : null}
    </div>
  );
}
