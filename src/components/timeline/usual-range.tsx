"use client";

/**
 * The person's own usual range behind the value line whose point is tapped or
 * focused, as of that point's day: a pale band across the days it is made of,
 * on the line's own scale and cut off at its row, so the line never moves for
 * it, and the range in words on the point's card. It describes what is usual
 * for this person and grades nothing.
 */
import { useActiveRecordName } from "@/hooks/use-record-capabilities";
import { USUAL_RANGE_DAYS } from "@/lib/day/contract";
import { useTranslations } from "@/lib/i18n/context";

import type { SeriesValueFormat } from "./series-format";
import { seriesY, type SeriesLayout } from "./series-geometry";
import { dayNumber } from "./timeline-dates";
import type { Scale } from "./timeline-geometry";

/** The point that is tapped or focused: its line and the day it opens. */
export interface HeldPoint {
  key: string;
  day: string;
}

export interface UsualRange {
  key: string;
  /** The day it is the range of; it is made of the days before. */
  day: string;
  lo: number;
  hi: number;
}

/** The band's upper edge and height in the row; null when it lies outside. */
export function usualBand(
  series: Pick<SeriesLayout, "top" | "height" | "lo" | "hi">,
  range: Pick<UsualRange, "lo" | "hi">,
): { y: number; height: number } | null {
  const inRow = (value: number) =>
    Math.min(
      series.top + series.height,
      Math.max(series.top, seriesY(series, value)),
    );
  const y = inRow(range.hi);
  const height = inRow(range.lo) - y;
  return height > 0 ? { y, height } : null;
}

/** The days the range of `day` is made of, as far as the chart shows them. */
export function usualSpan(
  scale: Pick<Scale, "x" | "x0" | "x1">,
  day: string,
): { x: number; width: number } | null {
  const x = Math.max(scale.x0, scale.x(dayNumber(day) - USUAL_RANGE_DAYS));
  const width = Math.min(scale.x1, scale.x(day)) - x;
  return width > 0 ? { x, width } : null;
}

export function UsualBand({
  series,
  range,
  scale,
}: {
  series: SeriesLayout;
  range: UsualRange;
  scale: Scale;
}) {
  const band = usualBand(series, range);
  const span = usualSpan(scale, range.day);
  if (!band || !span) return null;
  return (
    <rect
      data-slot="timeline-usual-band"
      x={span.x}
      y={band.y}
      width={span.width}
      height={band.height}
      fill="currentColor"
      opacity={0.12}
    />
  );
}

/**
 * "Your usual range: 78.0 to 82.0 kg", or null without a range; "then" where
 * the point is not today's. In another person's record it does not say "your".
 */
export function useUsualRangeText(
  range: UsualRange | null,
  unit: string | null,
  format: SeriesValueFormat,
  today: string,
): string | null {
  const { t } = useTranslations();
  const another = useActiveRecordName() !== null;
  if (!range) return null;
  const pair = format.pair(range.key, range.lo, range.hi, unit);
  const words = {
    lo: pair.from,
    hi: pair.unit ? `${pair.to}\u00a0${pair.unit}` : pair.to,
  };
  if (range.day === today)
    return t(another ? "day.usualRange" : "timeline.usualRange", words);
  return t(
    another ? "timeline.usualRangeThenOther" : "timeline.usualRangeThen",
    words,
  );
}

/** The range on the point's card. */
export function UsualRangeLine({ text }: { text: string }) {
  return (
    <p
      className="text-muted-foreground mt-1 text-xs"
      data-slot="timeline-usual-range"
    >
      {text}
    </p>
  );
}
