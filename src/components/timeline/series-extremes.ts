/**
 * The small numbers at a value line's highest and lowest point. Above the
 * highest and below the lowest point there is never a line, a point or the
 * other number, and the row's own padding keeps them clear of the next row.
 * The newest point gets none: its value stands beside the line's name.
 */
import type { SeriesLayout, SeriesPointLayout } from "./series-geometry";
import { estimateTextWidth } from "./timeline-geometry";

export const EXTREME_FONT_SIZE = 11;
/** Height of a digit at that size. */
const DIGIT_HEIGHT = 8;
/** Clear space between the point's centre and the number. */
const POINT_GAP = 4;

export interface ExtremeLabel {
  which: "high" | "low";
  /** The point it belongs to. */
  t: string;
  text: string;
  /** Left edge and baseline of the text. */
  x: number;
  y: number;
}

/** The latest of the points that are highest (or lowest). */
function extreme(
  points: readonly SeriesPointLayout[],
  which: "high" | "low",
): SeriesPointLayout {
  return points.reduce((best, p) =>
    which === "high"
      ? p.mean >= best.mean
        ? p
        : best
      : p.mean <= best.mean
        ? p
        : best,
  );
}

/**
 * The numbers of one line between `x0` and `x1`. None when the highest and
 * the lowest read the same: a level line has neither.
 */
export function extremeLabels(
  series: Pick<SeriesLayout, "points">,
  /** Both numbers as they read, with equal decimals. */
  read: (low: number, high: number) => { from: string; to: string },
  x0: number,
  x1: number,
): ExtremeLabel[] {
  const { points } = series;
  if (points.length < 2) return [];
  const high = extreme(points, "high");
  const low = extreme(points, "low");
  const texts = read(low.mean, high.mean);
  if (texts.from === texts.to) return [];
  return [
    { which: "high" as const, point: high, text: texts.to },
    { which: "low" as const, point: low, text: texts.from },
  ].flatMap(({ which, point, text }) => {
    if (point === points.at(-1)) return [];
    const width = estimateTextWidth(text, EXTREME_FONT_SIZE);
    return {
      which,
      t: point.t,
      text,
      x: Math.min(x1 - width, Math.max(x0, point.x - width / 2)),
      y:
        which === "high"
          ? point.y - POINT_GAP
          : point.y + POINT_GAP + DIGIT_HEIGHT,
    };
  });
}
