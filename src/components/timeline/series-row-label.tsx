/**
 * A value or lab line's label in the chart's label column: the swatch, the
 * name (one or two lines) and the newest value under it. Everything here is
 * fitted to the column, `scale.x0 - 12` wide, so no translation and no long
 * value ever reaches into the plot.
 *
 * A line with nothing inside the window is one compact line: the name and a
 * muted dash beside it, no sentence and no empty plot.
 */
import type { TimelineDirection } from "@/lib/day/contract";

import { DIRECTION_ICON } from "./direction-sign";
import { fitText } from "./label-text";
import { seriesNameLines } from "./timeline-geometry";

/** Where a row's name and latest value start. */
export const SERIES_TEXT_X = 16;

const NAME_PX = 13;
const VALUE_PX = 12;
/** Room the dash of an empty row keeps at the column's right edge. */
const DASH_ROOM = 16;

export function SeriesRowLabel({
  top,
  columnRight,
  name,
  value,
  direction,
}: {
  top: number;
  /** The column's usable right edge: `scale.x0 - 12`. */
  columnRight: number;
  name: string;
  /** The newest value, written out; null when the window holds none. */
  value: string | null;
  /** The value really rose or fell over the span shown. */
  direction?: TimelineDirection;
}) {
  const width = columnRight - SERIES_TEXT_X;
  const lines =
    value === null
      ? [fitText(name, width - DASH_ROOM, NAME_PX)]
      : seriesNameLines(name, width, NAME_PX);
  const valueY = top + 30 + (lines.length - 1) * 15;
  const Direction = direction && value !== null && DIRECTION_ICON[direction];
  return (
    <>
      <line
        data-slot="timeline-series-swatch"
        x1={1.5}
        x2={10.5}
        y1={top + 8}
        y2={top + 8}
        stroke="currentColor"
        strokeWidth={3}
        strokeLinecap="round"
      />
      <text
        data-slot="timeline-series-name"
        x={SERIES_TEXT_X}
        y={top + 12}
        fontSize={NAME_PX}
        fontWeight={500}
        fill="var(--foreground)"
      >
        {lines.map((line, i) => (
          <tspan key={i} x={SERIES_TEXT_X} dy={i === 0 ? 0 : 15}>
            {line}
          </tspan>
        ))}
      </text>
      {value === null ? (
        <text
          data-slot="timeline-series-empty"
          x={columnRight}
          y={top + 12}
          fontSize={VALUE_PX}
          textAnchor="end"
          fill="var(--muted-foreground)"
        >
          –
        </text>
      ) : (
        <text
          data-slot="timeline-series-value"
          x={SERIES_TEXT_X}
          y={valueY}
          fontSize={VALUE_PX}
          fill="var(--muted-foreground)"
        >
          {fitText(value, width, VALUE_PX)}
        </text>
      )}
      {/* In the swatch's column, so the value stays where it always is. */}
      {Direction && (
        <Direction
          data-slot="timeline-series-direction"
          data-direction={direction}
          x={-1}
          y={valueY - 11}
          size={14}
          color="var(--foreground)"
        />
      )}
    </>
  );
}
