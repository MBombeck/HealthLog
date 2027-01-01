"use client";

/**
 * The comparison inside the chart: the compared weeks lightly shaded behind
 * the value lines, and per value one level line on each side of the entry
 * with its average beside the entry's day. Drawn over the faded weekly
 * lines, on the same scale. A value with too few days says so instead.
 */
import type {
  TimelineCompareResponse,
  TimelineCompareValue,
} from "@/lib/day/contract";
import { useTranslations } from "@/lib/i18n/context";

import { isTold, sharedTooFew, sideDays, toldTexts } from "./compare-model";
import { seriesY, type SeriesLayout } from "./series-geometry";
import type { SeriesValueFormat } from "./series-format";
import { estimateTextWidth } from "./label-text";
import { type Scale } from "./timeline-geometry";
import { dayKey, dayNumber } from "./timeline-dates";

/** Room between the entry's line and a number. */
const NUMBER_GAP = 8;

const halo = {
  stroke: "var(--card)",
  strokeWidth: 5,
  strokeLinejoin: "round",
  paintOrder: "stroke",
} as const;

/** Where each side starts and ends, and the entry's day between them. */
function sidesOf(compare: TimelineCompareResponse, scale: Scale) {
  const day = scale.xMid(compare.date);
  return {
    day,
    from: scale.x(compare.before.from),
    to: scale.x(dayKey(dayNumber(compare.after.to) + 1)),
  };
}

/** The shaded weeks behind the value lines. */
export function CompareShade({
  compare,
  scale,
  top,
  bottom,
}: {
  compare: TimelineCompareResponse;
  scale: Scale;
  top: number;
  bottom: number;
}) {
  const { from, to } = sidesOf(compare, scale);
  return (
    <rect
      data-slot="timeline-compare-shade"
      x={from}
      y={top}
      width={Math.max(0, to - from)}
      height={Math.max(0, bottom - top)}
      fill="var(--foreground)"
      opacity={0.04}
    />
  );
}

/** One value's two averages, in the colour of its line. */
export function CompareLevels({
  compare,
  value,
  series,
  scale,
  format,
}: {
  compare: TimelineCompareResponse;
  value: TimelineCompareValue;
  series: SeriesLayout;
  scale: Scale;
  format: SeriesValueFormat;
}) {
  const { t } = useTranslations();
  const { day, from, to } = sidesOf(compare, scale);
  const total = sideDays(compare);
  if (!isTold(value)) {
    if (series.points.length === 0 || sharedTooFew(compare.values)) return null;
    const text = t("timeline.compare.tooFew", {
      before: value.before.days,
      after: value.after.days,
    });
    const half = estimateTextWidth(text, 12) / 2;
    return (
      <text
        data-slot="timeline-compare-too-few"
        x={Math.min(scale.x1 - half, Math.max(scale.x0 + half, day))}
        y={series.top + series.height / 2 + 4}
        textAnchor="middle"
        fontSize={12}
        fill="var(--foreground)"
        {...halo}
      >
        {text}
      </text>
    );
  }
  const texts = toldTexts(value, format, "");
  const higherFirst = value.before.mean >= value.after.mean;
  const sides = [
    { side: "before", x1: from, x2: day, above: higherFirst },
    { side: "after", x1: day, x2: to, above: !higherFirst },
  ] as const;
  return (
    <g data-slot="timeline-compare-levels" data-change={value.change}>
      {sides.map(({ side, x1, x2, above }, i) => {
        const { mean, days } = value[side];
        const y = seriesY(series, mean!);
        const textY = above ? y - 6 : y + 15;
        const missing =
          days < total[side]
            ? t("timeline.compare.daysOf", { days, total: total[side] })
            : null;
        return (
          <g key={side}>
            <line
              x1={x1}
              x2={x2}
              y1={y}
              y2={y}
              stroke="currentColor"
              strokeWidth={2.5}
            />
            <text
              x={i === 0 ? x2 - NUMBER_GAP : x1 + NUMBER_GAP}
              y={textY}
              textAnchor={i === 0 ? "end" : "start"}
              fontSize={12}
              fontWeight={500}
              fill="var(--foreground)"
              {...halo}
            >
              {i === 1 && texts.after}
              {/* Missing days stand on the number's far side, so both
                  numbers meet at the entry's line. */}
              {missing && (
                <tspan
                  dx={i === 1 ? 6 : 0}
                  fontSize={11}
                  fontWeight={400}
                  fill="var(--muted-foreground)"
                >
                  {missing}
                </tspan>
              )}
              {i === 0 && <tspan dx={missing ? 6 : 0}>{texts.before}</tspan>}
            </text>
          </g>
        );
      })}
    </g>
  );
}
