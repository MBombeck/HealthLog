"use client";

import type { TimelineCompareResponse } from "@/lib/day/contract";
import { useTranslations } from "@/lib/i18n/context";

import { isTold, toldTexts } from "./compare-model";
import { CompareLevels, CompareShade } from "./timeline-sheets.lazy";
import { formatSeriesValue, type SeriesValueFormat } from "./series-format";
import { seriesRowsEnd, type SeriesLayout } from "./series-geometry";
import { SeriesRowLabel } from "./series-row-label";
import { EXTREME_FONT_SIZE, extremeLabels } from "./series-extremes";
import type { layoutTimeline, Scale } from "./timeline-geometry";
import { UsualBand, type HeldPoint, type UsualRange } from "./usual-range";

/**
 * The value lines under the lanes, each in its own colour: the swatch beside
 * the name, the line, the dashed bridge over a gap, the points (hollow where
 * a mean rests on one or two readings) and the ring on the selected bucket.
 * Every mark of a line inherits one `color` from its group, so they cannot
 * drift apart.
 */
export function SeriesLines({
  layout,
  width,
  selectedBucket,
  seriesLabel,
  seriesColor,
  fmt,
  compare = null,
  usual = null,
  held = null,
}: {
  layout: NonNullable<ReturnType<typeof layoutTimeline>>;
  width: number;
  selectedBucket: string | null;
  seriesLabel: (key: string) => string;
  seriesColor: (key: string) => string;
  fmt: SeriesValueFormat;
  compare?: TimelineCompareResponse | null;
  /** The usual range of the line that is tapped or focused. */
  usual?: UsualRange | null;
  /** The point that is tapped or focused. */
  held?: HeldPoint | null;
}) {
  const { t } = useTranslations();
  const { scale, seriesTop } = layout;
  return (
    <>
      {layout.series.length > 0 && (
        <line
          x1={0}
          x2={width}
          y1={seriesTop - 18}
          y2={seriesTop - 18}
          stroke="var(--border)"
        />
      )}
      {compare && layout.series.length > 0 && (
        <CompareShade
          compare={compare}
          scale={scale}
          top={seriesTop - 10}
          bottom={seriesRowsEnd(layout.series, seriesTop)}
        />
      )}
      {layout.series.map((series) => {
        const color = seriesColor(series.key);
        const compared = compare?.values.find((v) => v.key === series.key);
        return (
          <g
            key={series.key}
            data-series={series.key}
            data-color={color}
            color={color}
          >
            {!compare && usual?.key === series.key && (
              <UsualBand series={series} range={usual} scale={scale} />
            )}
            <SeriesRowLabel
              top={series.top}
              columnRight={scale.x0 - 12}
              name={seriesLabel(series.key)}
              direction={compare ? undefined : series.direction}
              value={
                compare
                  ? compared && isTold(compared)
                    ? toldTexts(compared, fmt, t("timeline.compare.same"))
                        .difference
                    : null
                  : series.latest === null
                    ? null
                    : formatSeriesValue(
                        series.key,
                        series.latest,
                        series.unit,
                        fmt,
                      )
              }
            />
            <g opacity={compared && isTold(compared) ? 0.28 : undefined}>
              <SeriesMarks
                series={series}
                selectedBucket={compare ? null : selectedBucket}
              />
            </g>
            {!compare && (
              <SeriesExtremes
                series={series}
                scale={scale}
                fmt={fmt}
                heldDay={held?.key === series.key ? held.day : null}
              />
            )}
            {compared && (
              <CompareLevels
                compare={compare!}
                value={compared}
                series={series}
                scale={scale}
                format={fmt}
              />
            )}
          </g>
        );
      })}
    </>
  );
}

/** A line's own marks: the strokes, the points and the selected bucket. */
function SeriesMarks({
  series,
  selectedBucket,
}: {
  series: SeriesLayout;
  selectedBucket: string | null;
}) {
  return (
    <>
      {series.path && (
        <path
          d={series.path}
          data-slot="timeline-series-line"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
      {series.bridges && (
        <path
          d={series.bridges}
          data-slot="timeline-series-bridge"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.2}
          strokeOpacity={0.7}
          strokeDasharray="3 3"
          strokeLinecap="round"
        />
      )}
      {series.points.map((point) => (
        <circle
          key={point.t}
          data-slot="timeline-series-point"
          data-t={point.t}
          data-count={point.count}
          data-thin={point.thin ? "true" : "false"}
          cx={point.x}
          cy={point.y}
          r={point.thin ? 2.75 : 2.5}
          fill={point.thin ? "var(--card)" : "currentColor"}
          stroke="currentColor"
          strokeWidth={point.thin ? 1.4 : 0}
        />
      ))}
      {series.points
        .filter((point) => point.t === selectedBucket)
        .map((point) => (
          <circle
            key={`selected-${point.t}`}
            data-slot="timeline-series-selected"
            cx={point.x}
            cy={point.y}
            r={5}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
          />
        ))}
    </>
  );
}

/**
 * The numbers at the line's highest and lowest point. The point held on
 * `heldDay` has none: its ring would run through the number its card says.
 */
function SeriesExtremes({
  series,
  scale,
  fmt,
  heldDay,
}: {
  series: SeriesLayout;
  scale: Scale;
  fmt: SeriesValueFormat;
  heldDay: string | null;
}) {
  const labels = extremeLabels(
    series,
    (low, high) => fmt.pair(series.key, low, high, series.unit),
    scale.x0,
    scale.x1,
  ).filter((label) => label.t !== heldDay);
  return labels.map((label) => (
    <text
      key={label.which}
      data-slot="timeline-series-extreme"
      data-which={label.which}
      data-t={label.t}
      x={label.x}
      y={label.y}
      fontSize={EXTREME_FONT_SIZE}
      fill="var(--muted-foreground)"
      // Keeps the selection's line from running through a number.
      stroke="var(--card)"
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
    >
      {label.text}
    </text>
  ));
}
