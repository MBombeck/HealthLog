/**
 * The value lines and lab lines under the timeline's lanes, as pure
 * geometry (v1.42, #613; lab lines #1299). `timeline-geometry.ts` stacks
 * them under the lanes; each row is laid out here on its own scale.
 */
import {
  TIMELINE_SYMPTOM_SCALE,
  timelineSymptomDefinitionId,
  type TimelineBucket,
  type TimelineDirection,
  type TimelineLabPoint,
  type TimelineLabSeries,
  type TimelineSeries,
} from "@/lib/day/contract";

import { bucketAfter, bucketIndex, dayNumber } from "./timeline-dates";
import type { Scale, TimeWindow } from "./timeline-geometry";

/** Height of one value line, label included. */
export const SERIES_HEIGHT = 60;

/**
 * Height of a line with nothing inside the window: its name and a muted dash
 * on one line, no plot and no band. An empty full-height row only showed
 * blank space, and its sentence in the label column ran into the plot.
 */
export const EMPTY_SERIES_HEIGHT = 28;

/** The slot a row takes, its gap included. */
export function seriesRowSpan(points: number): number {
  return points === 0 ? EMPTY_SERIES_HEIGHT : SERIES_HEIGHT;
}

/** Where the row after `rows` starts: `top` when there are none. */
export function seriesRowsEnd(
  rows: readonly { top: number; span: number }[],
  top: number,
): number {
  const last = rows.at(-1);
  return last ? last.top - 6 + last.span : top;
}

/* ─── Value lines ─────────────────────────────────────────────────────────── */

export interface SeriesPointLayout {
  /** The bucket's first day. */
  t: string;
  mean: number;
  /** Readings behind the mean. */
  count: number;
  x: number;
  y: number;
  /** Fewer than {@link THIN_BUCKET_COUNT} readings: drawn hollow. */
  thin: boolean;
}

export interface SeriesLayout {
  key: string;
  unit: string | null;
  /** Up or down over the span shown; absent without a real change. */
  direction?: TimelineDirection;
  top: number;
  height: number;
  /** The row's whole slot: {@link SERIES_HEIGHT}, or less when empty. */
  span: number;
  /** SVG path data of the solid runs; empty when no two points touch. */
  path: string;
  /** SVG path data of the dashed bridges over short gaps; may be empty. */
  bridges: string;
  /** The most recent mean inside the window, or null. */
  latest: number | null;
  points: SeriesPointLayout[];
  /** The values at the row's lower and upper edge. */
  lo: number;
  hi: number;
}

/** Where `value` sits in a line's row. */
export function seriesY(
  row: Pick<SeriesLayout, "top" | "height" | "lo" | "hi">,
  value: number,
): number {
  return row.top + row.height * (1 - (value - row.lo) / (row.hi - row.lo));
}

/** A value line, with values its scale must hold besides its points. */
export type ScaledSeries = TimelineSeries & { holds?: readonly number[] };

/** A bucket mean from fewer readings than this is drawn hollow. */
export const THIN_BUCKET_COUNT = 3;

/**
 * The most missing buckets a dashed bridge spans. Beyond it the line stops
 * and starts again, so a long silence reads as one and not as a trend.
 *
 * The rule is one length, about six months between the two points a bridge
 * joins, never more, and never more than a third of what the zoom shows:
 * one missing quarter (the points are six months apart), two missing months
 * in a year (three months apart, a sixth of the window) and four missing
 * weeks in three months (five weeks apart, the window's third). A longer
 * bridge would draw a slope through a stretch where nothing was measured.
 */
export const MAX_BRIDGED_GAP: Readonly<Record<TimelineBucket, number>> = {
  quarter: 1,
  month: 2,
  week: 4,
  // Days come only with a chosen range under six weeks. Three missing days
  // (points four days apart) bridge a weekend away or a forgotten cuff;
  // a longer silence in a window that short is a break worth seeing, and
  // the bridge stays well under a third of even a two-week range.
  day: 3,
};

/**
 * One neutral line per series, scaled to its own range inside the window (a
 * symptom's to the fixed intensity scale, `TIMELINE_SYMPTOM_SCALE`).
 * A point sits in the middle of its bucket, and every bucket with a reading
 * gets its point, so one month with no neighbours stays visible. Missing
 * buckets stay missing: a short gap is bridged by a dashed stroke
 * ({@link MAX_BRIDGED_GAP}) that joins the two real points and invents none
 * between them, a longer one breaks the line.
 */
export function layoutSeries(
  series: readonly ScaledSeries[],
  top: number,
  window: TimeWindow,
  scale: Scale,
  bucket: TimelineBucket,
): SeriesLayout[] {
  let cursor = top;
  return series.map((s) => {
    const rowTop = cursor + 6;
    const height = SERIES_HEIGHT - 16;
    // A bucket that starts before the window still belongs to it while any
    // of its days lie inside.
    const inside = s.points
      .filter((p) => p.t <= window.to && bucketAfter(p.t, bucket) > window.from)
      .sort((a, b) => (a.t < b.t ? -1 : 1));
    const span = seriesRowSpan(inside.length);
    cursor += span;
    if (inside.length === 0) {
      return {
        key: s.key,
        unit: s.unit,
        top: rowTop,
        height: span - 12,
        span,
        path: "",
        bridges: "",
        latest: null,
        points: [],
        lo: 0,
        hi: 1,
      };
    }
    // A symptom line sits on the intensity scale whatever the window
    // holds (#981): a 3 reads as a 3, not as the top of a quiet stretch.
    const fixed =
      timelineSymptomDefinitionId(s.key) !== null
        ? TIMELINE_SYMPTOM_SCALE
        : null;
    const held = [...inside.map((p) => p.mean), ...(s.holds ?? [])];
    let lo = fixed ? fixed.min : Math.min(...held);
    let hi = fixed ? fixed.max : Math.max(...held);
    const pad = fixed
      ? (hi - lo) * 0.05
      : Math.max((hi - lo) * 0.12, Math.abs(hi) * 0.01, 0.5);
    lo -= pad;
    hi += pad;
    const row = { top: rowTop, height, lo, hi };
    const points = inside.map((p) => {
      const mid = (dayNumber(p.t) + dayNumber(bucketAfter(p.t, bucket))) / 2;
      const x = Math.min(scale.markX1, Math.max(scale.markX0, scale.x(mid)));
      return {
        t: p.t,
        mean: p.mean,
        count: p.count,
        x,
        y: seriesY(row, p.mean),
        thin: p.count < THIN_BUCKET_COUNT,
      };
    });
    // eslint-disable-next-line healthlog/no-unlocalised-decimal -- SVG coordinates, read by the renderer, not a person
    const xy = (p: SeriesPointLayout) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    let path = "";
    let bridges = "";
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const cur = points[i];
      const missing =
        bucketIndex(cur.t, bucket) - bucketIndex(prev.t, bucket) - 1;
      if (missing === 0) {
        // Continue the run, or open a new one at the previous point.
        path += path.endsWith(xy(prev))
          ? `L${xy(cur)}`
          : `M${xy(prev)}L${xy(cur)}`;
      } else if (missing <= MAX_BRIDGED_GAP[bucket]) {
        bridges += `M${xy(prev)}L${xy(cur)}`;
      }
    }
    return {
      key: s.key,
      unit: s.unit,
      top: rowTop,
      height,
      span,
      path,
      bridges,
      latest: inside[inside.length - 1].mean,
      direction: s.direction,
      points,
      lo,
      hi,
    };
  });
}

/* ─── Lab lines ───────────────────────────────────────────────────────────── */

export interface LabPointLayout extends TimelineLabPoint {
  x: number;
  y: number;
}

export interface LabSeriesLayout {
  key: string;
  biomarkerId: string;
  unit: string;
  top: number;
  height: number;
  /** The row's whole slot: {@link SERIES_HEIGHT}, or less when empty. */
  span: number;
  /** SVG path data joining the points in time order; empty under two. */
  path: string;
  /**
   * The reference range as y positions inside the row: `top` / `bottom` of
   * the band, null on a side the range leaves open.
   */
  band: { top: number | null; bottom: number | null } | null;
  /** The newest point inside the window, or null. */
  latest: LabPointLayout | null;
  points: LabPointLayout[];
  excluded: number;
}

/**
 * One row per lab marker, below the value lines and in their rhythm, each on
 * its own scale. A lab line is its readings: a point per reading on the day
 * of the draw, joined in time order by a thin stroke, never a mean and never
 * a value between readings (#1299). The scale holds the points and the
 * reference range together, as the labs page's chart does, so the band
 * behind the points is always in view and a point outside it reads as
 * outside at a glance.
 */
export function layoutLabSeries(
  series: readonly TimelineLabSeries[],
  top: number,
  window: TimeWindow,
  scale: Scale,
): LabSeriesLayout[] {
  let cursor = top;
  return series.map((s) => {
    const rowTop = cursor + 6;
    const inside = s.points.filter(
      (p) => p.date >= window.from && p.date <= window.to,
    );
    const span = seriesRowSpan(inside.length);
    cursor += span;
    const height = span === SERIES_HEIGHT ? SERIES_HEIGHT - 16 : span - 12;
    const bounds = [s.band?.low, s.band?.high].filter(
      (b): b is number => typeof b === "number",
    );
    const values = [...inside.map((p) => p.value), ...bounds];
    let lo = values.length > 0 ? Math.min(...values) : 0;
    let hi = values.length > 0 ? Math.max(...values) : 1;
    // A lone value, or a range of one number, still needs a span to sit in.
    const pad = hi > lo ? (hi - lo) * 0.12 : Math.abs(hi) * 0.1 || 1;
    lo -= pad;
    hi += pad;
    const y = (v: number) => rowTop + height * (1 - (v - lo) / (hi - lo));
    const points = inside.map((p) => ({
      ...p,
      x: Math.min(scale.markX1, Math.max(scale.markX0, scale.xMid(p.date))),
      y: y(p.value),
    }));
    // eslint-disable-next-line healthlog/no-unlocalised-decimal -- SVG coordinates, read by the renderer, not a person
    const xy = (p: LabPointLayout) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    const path =
      points.length > 1
        ? points.map((p, i) => `${i === 0 ? "M" : "L"}${xy(p)}`).join("")
        : "";
    // An empty row paints no range: a band with nothing on it is noise.
    const band =
      points.length > 0 &&
      s.band &&
      (s.band.low !== null || s.band.high !== null)
        ? {
            top: s.band.high === null ? null : y(s.band.high),
            bottom: s.band.low === null ? null : y(s.band.low),
          }
        : null;
    return {
      key: s.key,
      biomarkerId: s.biomarkerId,
      unit: s.unit,
      top: rowTop,
      height,
      span,
      path,
      band,
      latest: points.at(-1) ?? null,
      points,
      excluded: s.excluded,
    };
  });
}
