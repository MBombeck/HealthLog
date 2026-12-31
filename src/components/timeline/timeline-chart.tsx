"use client";

/**
 * The timeline's lanes and value lines, as one hand-drawn SVG (v1.42, #613).
 *
 * Recharts draws every value chart in the app and stays there; it cannot lay
 * periods and events out in lanes on a shared time axis, so this one surface
 * is plain SVG, like the mood and intake heatmaps. Nothing is decided here:
 * `timeline-geometry.ts` places every mark and label, this file paints them.
 *
 * Reading it without sight or without a mouse:
 *   - The drawing itself is `aria-hidden`. A visually hidden table beside it
 *     lists every entry with its lane, start and end, and a one-line summary
 *     names the window and the lanes.
 *   - The chart is one tab stop. Left and right move the selection by a day,
 *     a month or a year with the zoom; Home and End jump to the oldest data
 *     and to today; Enter opens the selected day. The selection bar under the
 *     chart announces each move.
 *   - A pointer selects with a click and opens the day with a double click.
 *
 * The width comes from a ResizeObserver, so a docked day panel that narrows
 * the card re-runs the layout: labels that no longer fit are left out, never
 * overlapped.
 */
import { useOpenHref } from "@/hooks/use-open-href";
import type { IsoWeekday } from "@/lib/week-start";
import { metricHref } from "@/lib/links/metric-hrefs";
import Link from "next/link";
import { SeriesPointTips } from "./series-point-tips";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import type {
  TimelineBucket,
  TimelineCompareResponse,
  TimelineLaneKey,
  TimelineResponse,
  TimelineZoom,
} from "@/lib/day/contract";
import { resolveIntlLocale } from "@/lib/format-locale";
import { useTranslations } from "@/lib/i18n/context";

import { useItemWords } from "./item-words";
import { PointMark, SpanMark } from "./timeline-marks";
import {
  LabLines,
  LabSeriesTable,
  useLabValueText,
  type LabValueText,
} from "./lab-lines";
import { SeriesTable, TimelineTable, bucketText } from "./timeline-tables";
import { LANE_ICON } from "./lane-icons";
import { TIMELINE_LANE_LABEL_KEY } from "./label-keys";
import {
  bucketStart,
  formatMonthShort,
  formatMonthYear,
  timelineWeekStart,
} from "./timeline-dates";
import { estimateTextWidth, fitText, labelAnchor } from "./label-text";
import {
  AXIS_HEIGHT,
  LANE_COLOR,
  wrapToWidth,
  layoutTimeline,
  zoomShape,
  type TimeWindow,
} from "./timeline-geometry";
import { gridTicks, type GridTick, todayLabelFits } from "./timeline-grid";
import { dateAtPointer, stepSelection } from "./timeline-interaction";
import { SERIES_HEIGHT, type ScaledSeries } from "./series-geometry";
import { SeriesLines } from "./series-lines";
import { isTold } from "./compare-model";
import type { SeriesValueFormat } from "./series-format";
import type { HeldPoint, UsualRange } from "./usual-range";

export interface TimelineChartProps {
  timeline: TimelineResponse;
  window: TimeWindow;
  zoom: TimelineZoom;
  today: string;
  selected: string | null;
  hiddenLanes: ReadonlySet<TimelineLaneKey>;
  seriesLabel: (key: string) => string;
  /** The colour of a value line (`series-colors.ts`), as a token string. */
  seriesColor: (key: string) => string;
  /** How a value reads (`useSeriesValueFormat`). */
  seriesFormat: SeriesValueFormat;
  /** The averages before and after an entry, while they are compared. */
  compare?: TimelineCompareResponse | null;
  /** The usual range of the line that is tapped or focused. */
  usual?: UsualRange | null;
  /** Which value line is tapped or focused, or null. */
  /** The point that is tapped or focused, as `onHold` reported it. */
  held?: HeldPoint | null;
  onHold?: (point: HeldPoint | null) => void;
  onSelect: (date: string) => void;
  onOpenDay: (date: string) => void;
}

/** Observed content width of an element, 0 until measured. */
function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.width ?? el.clientWidth);
      setWidth((prev) => (prev === next ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function TimelineChart({
  timeline,
  window,
  zoom,
  today,
  selected,
  hiddenLanes,
  seriesLabel,
  seriesColor,
  seriesFormat,
  compare = null,
  usual = null,
  held = null,
  onHold,
  onSelect,
  onOpenDay,
}: TimelineChartProps) {
  const { t, locale } = useTranslations();
  const words = useItemWords();
  const fmt = seriesFormat;
  const labValueText = useLabValueText();
  const intl = resolveIntlLocale(locale);
  const { ref, width } = useElementWidth<HTMLDivElement>();

  const lanes = useMemo(
    () => timeline.lanes.filter((l) => !hiddenLanes.has(l.key)),
    [timeline.lanes, hiddenLanes],
  );
  const layout = useMemo(
    () =>
      width > 0
        ? layoutTimeline({
            width,
            window,
            lanes,
            series: withCompared(timeline.series, compare),
            labSeries: timeline.labSeries,
            bucket: timeline.bucket,
            words,
            startMissing: t("timeline.startUnknown"),
            today,
          })
        : null,
    [
      width,
      window,
      lanes,
      timeline.series,
      compare,
      timeline.labSeries,
      timeline.bucket,
      words,
      t,
      today,
    ],
  );

  const floor = timeline.range.dataFrom ?? window.from;
  const shape = zoomShape(zoom, window);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    const current = selected ?? today;
    let next: string | null = null;
    if (event.key === "ArrowLeft")
      next = stepSelection(current, -1, shape, today, floor);
    else if (event.key === "ArrowRight")
      next = stepSelection(current, 1, shape, today, floor);
    else if (event.key === "Home") next = floor;
    else if (event.key === "End") next = today;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpenDay(current);
      return;
    }
    if (next !== null) {
      event.preventDefault();
      onSelect(next);
    }
  }

  function pointerDate(event: React.MouseEvent<SVGSVGElement>): string | null {
    if (!layout) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < layout.scale.x0) return null;
    return dateAtPointer(layout, x, y);
  }

  const summary = t("timeline.chartLabel", {
    from: formatMonthYear(window.from, intl),
    to: formatMonthYear(window.to, intl),
  });

  return (
    <div className="space-y-3">
      <div
        ref={ref}
        role="group"
        aria-roledescription={t("timeline.title")}
        aria-label={summary}
        aria-describedby="timeline-chart-help"
        tabIndex={0}
        onKeyDown={handleKey}
        data-slot="timeline-chart"
        data-width={width}
        data-window-from={window.from}
        data-window-to={window.to}
        className="focus-visible:ring-ring/50 relative rounded-lg outline-none focus-visible:ring-2"
      >
        <p id="timeline-chart-help" className="sr-only">
          {t("timeline.keyboardHint")}
        </p>
        {layout ? (
          <svg
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            data-plot-left={layout.scale.x0}
            data-plot-right={layout.scale.x1}
            data-axis-start={layout.scale.xMid(layout.scale.fromDay)}
            data-axis-end={layout.scale.xMid(layout.scale.toDay - 1)}
            aria-hidden="true"
            className="block select-none"
            onClick={(e) => {
              const date = pointerDate(e);
              if (date) onSelect(date);
            }}
            onDoubleClick={(e) => {
              const date = pointerDate(e);
              if (date) onOpenDay(date);
            }}
          >
            <ChartBody
              layout={layout}
              window={window}
              zoom={shape}
              today={today}
              selected={selected}
              dataFrom={timeline.range.dataFrom}
              bucket={timeline.bucket}
              weekStart={timelineWeekStart(timeline)}
              seriesLabel={seriesLabel}
              seriesColor={seriesColor}
              intl={intl}
              t={t}
              fmt={fmt}
              compare={compare}
              usual={usual}
              held={held}
              labValueText={labValueText}
            />
          </svg>
        ) : (
          <div className="h-64" />
        )}
        {layout ? (
          <>
            <SeriesNameLinks layout={layout} seriesLabel={seriesLabel} />
            <SeriesPointTips
              layout={layout}
              today={today}
              seriesLabel={seriesLabel}
              seriesColor={seriesColor}
              fmt={fmt}
              usual={usual}
              onHold={onHold}
              bucketLabel={(start) =>
                bucketText(start, timeline.bucket, intl, t)
              }
              onSelect={onSelect}
              onOpenDay={onOpenDay}
            />
          </>
        ) : null}
      </div>
      <TimelineTable
        timeline={timeline}
        hiddenLanes={hiddenLanes}
        intl={intl}
      />
      <SeriesTable
        timeline={timeline}
        window={window}
        seriesLabel={seriesLabel}
        fmt={fmt}
        intl={intl}
      />
      <LabSeriesTable
        labSeries={timeline.labSeries}
        window={window}
        label={seriesLabel}
        valueText={labValueText}
        intl={intl}
      />
    </div>
  );
}

/**
 * A value line's name leads to its metric's page, as a day-view tile does
 * (`metricHref`). The names are drawn in the SVG; the links lie over them as
 * HTML, so they take focus, a hover and a 44 px target. A kind without a page
 * keeps a plain name. Enter on a link never reaches the chart's own.
 */
export function SeriesNameLinks({
  layout,
  seriesLabel,
}: {
  layout: NonNullable<ReturnType<typeof layoutTimeline>>;
  seriesLabel: (key: string) => string;
}) {
  const openHref = useOpenHref();
  // A lab line's name leads to its marker's page on the labs list.
  const rows = [
    ...layout.series.map((s) => ({
      key: s.key,
      top: s.top,
      span: s.span,
      href: metricHref(s.key),
    })),
    ...layout.labSeries.map((s) => ({
      key: s.key,
      top: s.top,
      span: s.span,
      href: `/labs/${encodeURIComponent(s.biomarkerId)}`,
    })),
  ];
  return (
    <>
      {rows.map((series) => {
        const href = openHref(series.href);
        if (!href) return null;
        return (
          <Link
            key={series.key}
            href={href}
            data-slot="timeline-series-link"
            data-series={series.key}
            aria-label={seriesLabel(series.key)}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className="hover:bg-foreground/5 focus-visible:ring-ring/50 absolute left-0 rounded-md outline-none focus-visible:ring-2"
            style={{
              // A full row takes a 44 px target; a compact empty row its
              // own slot, so the targets of stacked rows never overlap.
              top:
                series.span < SERIES_HEIGHT ? series.top - 6 : series.top - 4,
              width: layout.scale.x0 - 8,
              height:
                series.span < SERIES_HEIGHT
                  ? series.span
                  : Math.max(44, SERIES_HEIGHT - 12),
            }}
          />
        );
      })}
    </>
  );
}

interface ChartBodyProps {
  layout: NonNullable<ReturnType<typeof layoutTimeline>>;
  window: TimeWindow;
  zoom: Exclude<TimelineZoom, "range">;
  today: string;
  selected: string | null;
  dataFrom: string | null;
  bucket: TimelineBucket;
  weekStart: IsoWeekday;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  intl: string;
  t: ReturnType<typeof useTranslations>["t"];
  fmt: SeriesValueFormat;
  compare: TimelineCompareResponse | null;
  usual: UsualRange | null;
  held: HeldPoint | null;
  labValueText: LabValueText;
}

function ChartBody({
  layout,
  window,
  zoom,
  today,
  selected,
  dataFrom,
  bucket,
  weekStart,
  seriesLabel,
  seriesColor,
  intl,
  t,
  fmt,
  compare,
  usual,
  held,
  labValueText,
}: ChartBodyProps) {
  const { scale, height, width } = layout;
  const todayInWindow = today >= window.from && today <= window.to;
  const todayX = scale.xMid(today);
  const todayLabel = t("timeline.today");
  const todayLabelWidth = estimateTextWidth(todayLabel, 11);
  const ticks = gridTicks(window, zoom, scale, {
    year: (k) => k.slice(0, 4),
    monthShort: (k) => formatMonthShort(k, intl),
    monthYear: (k) => formatMonthYear(k, intl),
    weekStart,
  });
  const showTodayLabel =
    todayInWindow && todayLabelFits(ticks, todayX, todayLabelWidth, scale.x0);
  const noDataUntil =
    dataFrom && dataFrom > window.from && dataFrom <= window.to
      ? scale.x(dataFrom)
      : null;
  // The bucket that holds the selected day: its point on every line is
  // ringed in the line's colour, so the selection reads on each scale.
  const selectedBucket =
    selected && selected >= window.from && selected <= window.to
      ? bucketStart(selected, bucket, weekStart)
      : null;

  return (
    <g fontFamily="inherit">
      <defs>
        <linearGradient id="timeline-fade">
          <stop offset="0" stopColor="var(--card)" />
          <stop offset="1" stopColor="var(--card)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {noDataUntil !== null && (
        <NoDataShade
          x0={scale.x0}
          until={noDataUntil}
          height={height}
          label={t("timeline.noDataYet")}
        />
      )}

      <GridLines ticks={ticks} height={height} />

      {/* Lanes. */}
      {layout.lanes.map((lane, index) => {
        const Icon = LANE_ICON[lane.key];
        const color = LANE_COLOR[lane.key];
        return (
          <g key={lane.key} data-lane={lane.key}>
            {index > 0 && (
              <line
                x1={0}
                x2={width}
                y1={lane.top}
                y2={lane.top}
                stroke="var(--border)"
                strokeOpacity={0.6}
              />
            )}
            <Icon
              x={0}
              y={lane.top + 7}
              width={16}
              height={16}
              color="var(--muted-foreground)"
              strokeWidth={2}
            />
            <text
              x={24}
              y={lane.top + 19}
              fontSize={13}
              fontWeight={500}
              fill="var(--foreground)"
            >
              {fitText(t(TIMELINE_LANE_LABEL_KEY[lane.key]), scale.x0 - 30, 13)}
            </text>
            {/* A medication's bar is drawn in pieces of one item, so a
                piece is keyed by its item and its own first day. */}
            {lane.spans.map((span) => (
              <SpanMark
                key={`${span.item.id}:${span.segment?.start ?? span.item.start}`}
                span={span}
                color={color}
                x0={scale.x0}
                intl={intl}
                t={t}
              />
            ))}
            {lane.points.map((point) => (
              <PointMark
                key={point.item.id}
                point={point}
                color={color}
                intl={intl}
              />
            ))}
          </g>
        );
      })}

      {/* Value lines: one scale each, each in its own colour (the colour
          its type carries in the measurement list). The colour names the
          line, never a judgement of its values. */}
      <SeriesLines
        layout={layout}
        width={width}
        selectedBucket={selectedBucket}
        seriesLabel={seriesLabel}
        seriesColor={seriesColor}
        fmt={fmt}
        compare={compare}
        usual={usual}
        held={held}
      />

      {/* Lab lines (#1299): single readings, under the value lines. */}
      <LabLines
        layout={layout}
        selectedBucket={selectedBucket}
        bucket={bucket}
        seriesLabel={seriesLabel}
        seriesColor={seriesColor}
        valueText={labValueText}
      />

      {/* Today. */}
      {todayInWindow && (
        <g data-slot="timeline-today">
          <line
            x1={todayX}
            x2={todayX}
            y1={AXIS_HEIGHT - 6}
            y2={height}
            stroke="var(--muted-foreground)"
            strokeDasharray="2 3"
          />
          {showTodayLabel && (
            <text
              x={todayX - 4}
              y={14}
              textAnchor="end"
              fontSize={11}
              fill="var(--muted-foreground)"
            >
              {todayLabel}
            </text>
          )}
        </g>
      )}

      {selected && selected >= window.from && selected <= window.to && (
        <SelectionLine
          selected={selected}
          x={scale.xMid(selected)}
          y={height}
        />
      )}

      {/* The names last, over the today and selection lines, each on a
          halo of the card's colour: a line passing a name runs behind it
          and never through its letters. */}
      <g data-slot="timeline-labels">
        {layout.lanes.flatMap((lane) =>
          lane.labels.map((label, i) => (
            <text
              key={`label-${lane.key}-${label.itemId}-${i}`}
              data-label-lane={lane.key}
              data-label-item={label.itemId}
              {...labelAnchor(label, scale.x1 - 2)}
              y={label.y}
              fontSize={11}
              fill={
                label.strong ? "var(--foreground)" : "var(--muted-foreground)"
              }
              stroke="var(--card)"
              strokeWidth={3}
              strokeLinejoin="round"
              paintOrder="stroke"
            >
              {label.text}
            </text>
          )),
        )}
      </g>
    </g>
  );
}

/** The selected day, down the whole chart. */
function SelectionLine({
  selected,
  x,
  y,
}: {
  selected: string;
  x: number;
  y: number;
}) {
  return (
    <g data-slot="timeline-selection" data-date={selected}>
      <line
        x1={x}
        x2={x}
        y1={AXIS_HEIGHT - 6}
        y2={y}
        stroke="var(--foreground)"
        strokeWidth={1.2}
        strokeOpacity={0.8}
      />
      <circle cx={x} cy={AXIS_HEIGHT - 6} r={3.5} fill="var(--foreground)" />
    </g>
  );
}

/** The grid: a line per tick down the whole chart, a label on the labelled ones. */
function GridLines({
  ticks,
  height,
}: {
  ticks: readonly GridTick[];
  height: number;
}) {
  return ticks.map((tick) => (
    <g key={tick.key}>
      <line
        x1={tick.x}
        x2={tick.x}
        y1={tick.major ? AXIS_HEIGHT - 6 : AXIS_HEIGHT}
        y2={height}
        stroke="var(--border)"
        strokeOpacity={tick.major ? 0.9 : 0.45}
      />
      {tick.label && (
        <text
          x={tick.x + 6}
          y={14}
          fontSize={12}
          fontWeight={500}
          fill="var(--muted-foreground)"
        >
          {tick.label}
        </text>
      )}
    </g>
  ));
}

/**
 * The stretch before the record's first entry, shaded and named, so an empty
 * start reads as "no data yet" and not as a quiet period.
 */
function NoDataShade({
  x0,
  until,
  height,
  label,
}: {
  x0: number;
  until: number;
  height: number;
  label: string;
}) {
  return (
    <g data-slot="timeline-no-data">
      <rect
        x={x0}
        y={AXIS_HEIGHT}
        width={Math.max(0, until - x0)}
        height={height - AXIS_HEIGHT}
        fill="var(--muted)"
        opacity={0.4}
      />
      {wrapToWidth(label, until - x0 - 12).map((line, i, lines) => (
        <text
          key={line}
          x={x0 + 8}
          y={height - 8 - (lines.length - 1 - i) * 13}
          fontSize={11}
          fill="var(--muted-foreground)"
        >
          {line}
        </text>
      ))}
    </g>
  );
}

/** The lines with the averages their scales must hold while comparing. */
function withCompared(
  series: TimelineResponse["series"],
  compare: TimelineCompareResponse | null,
): readonly ScaledSeries[] {
  if (!compare) return series;
  return series.map((s) => {
    const value = compare.values.find((v) => v.key === s.key);
    return value && isTold(value)
      ? { ...s, holds: [value.before.mean, value.after.mean] }
      : s;
  });
}
