/**
 * The timeline's geometry, as pure functions (v1.42, #613).
 *
 * Everything the SVG draws is decided here, from the server's answer, the
 * width the card has and the zoom: the time window, the x-scale, the grid,
 * which row each period sits on, where each label goes and which labels are
 * left out, and the value lines below. The renderer only paints the result,
 * so every rule that matters (no label overlaps another label or a bar, no
 * label runs past the card edge, a span with an unknown start says so) is
 * provable without a browser.
 *
 * Text is never measured in the DOM. Label widths are estimated from the
 * character count at the label font size, deliberately on the wide side: an
 * estimate that runs short would let two labels touch, one that runs long
 * only leaves a label out a little early. A label that is left out is never
 * lost — the selection bar under the chart names every entry of the selected
 * month in full.
 */
import type {
  TimelineBucket,
  TimelineItem,
  TimelineItemKind,
  TimelineLabSeries,
  TimelineLane,
  TimelineLaneKey,
  TimelineSeries,
  TimelineZoom,
} from "@/lib/day/contract";

import { doseText, itemLine, type ItemWordsFn } from "./item-words";
import {
  seriesRowsEnd,
  layoutLabSeries,
  layoutSeries,
  type LabSeriesLayout,
  type SeriesLayout,
} from "./series-geometry";
import {
  doseSegments,
  medicationGroups,
  medicationPeriodItem,
  strayDoses,
  type MedicationGroup,
} from "./medication-rows";
import {
  addMonths,
  dayKey,
  dayNumber,
  endOfMonth,
  monthsBetween,
  startOfMonth,
} from "./timeline-dates";

/* ─── Constants ───────────────────────────────────────────────────────────── */

/** Height of the axis strip above the first lane. */
export const AXIS_HEIGHT = 26;
/** Centre of the first row below a lane's top edge. */
export const LANE_PAD_TOP = 16;
/** Distance between two row centres in one lane. */
export const ROW_HEIGHT = 22;
/** Last row centre to the lane's bottom edge. */
export const LANE_PAD_BOTTOM = 18;
/** Gap between the last lane and the first value line. */
export const SERIES_GAP = 18;
/** Label font size in the lanes, px. */
export const LABEL_FONT_PX = 11;
/** Estimated advance of one label character at 11 px, on the wide side. */
export const LABEL_CHAR_PX = 6.1;
/** Horizontal room a label keeps from anything beside it. */
export const LABEL_MARGIN = 6;
/** Two bars on one row keep at least this much air between them. */
export const BAR_GAP = 6;
/** Width of the dashed lead-in before a span whose start is unknown. */
export const UNKNOWN_START_LEAD = 28;
/** A click within this many px of a mark selects the mark's date. */
export const HIT_SLOP = 8;

/** Margin of a label set beside the mark it names. */
const BESIDE_MARGIN = 4;

/** Half the drawn width of each point glyph, for the occupancy map. */
const GLYPH_HALF_WIDTH: Record<PointShape, number> = {
  dot: 4,
  diamond: 7,
  square: 4.5,
  tick: 1,
  ring: 4,
  doseMark: 1,
};

/** Lane order, top to bottom: the contract's order. */
export const LANE_ORDER: readonly TimelineLaneKey[] = [
  "life",
  "illness",
  "seizures",
  "allergies",
  "medications",
  "vaccinations",
  "visits",
  "labs",
  "documents",
  "cycle",
];

/**
 * One colour per lane, as tokens. Never the only signal: every lane has its
 * name and icon at the left, and every kind its own shape.
 */
export const LANE_COLOR: Readonly<Record<TimelineLaneKey, string>> = {
  life: "var(--foreground)",
  illness: "var(--chart-5)",
  seizures: "var(--chart-5)",
  allergies: "var(--chart-3)",
  medications: "var(--chart-1)",
  vaccinations: "var(--chart-2)",
  visits: "var(--chart-4)",
  labs: "var(--chart-4)",
  documents: "var(--muted-foreground)",
  cycle: "var(--chart-3)",
};

/* ─── Window and scale ────────────────────────────────────────────────────── */

/** An inclusive range of calendar dates. */
export interface TimeWindow {
  from: string;
  to: string;
}

/**
 * The window a zoom shows.
 *
 * `all` follows the server's range (it knows where the record begins); the
 * fallback before an answer is the previous year up to today. `year` and
 * `quarter` are the last 12 and 3 months up to today while `anchor` (the
 * selected day) lies in them; an older anchor gets 12 and 3 whole months
 * that keep it in view. No window opens onto an empty future. `range` is
 * exactly the chosen stretch (`serverRange`), a future end included.
 */
export function windowFor(
  zoom: TimelineZoom,
  today: string,
  anchor: string | null,
  serverRange?: { from: string; to: string } | null,
): TimeWindow {
  if (zoom === "all" || zoom === "range") {
    if (serverRange) return { from: serverRange.from, to: serverRange.to };
    const year = Number(today.slice(0, 4));
    return { from: `${year - 1}-01-01`, to: today };
  }
  const months = zoom === "year" ? 12 : 3;
  // The latest stretch ends at today, not at the end of today's month: the
  // rest of the month is empty future, a third of a quarter at its start.
  const latest = {
    from: dayKey(dayNumber(addMonths(today, -months)) + 1),
    to: today,
  };
  if (!anchor || anchor > today || anchor >= latest.from) return latest;
  const ahead = zoom === "year" ? 5 : 1;
  const base = anchor;
  const lastMonth = startOfMonth(addMonths(startOfMonth(base), ahead));
  const capped =
    lastMonth > startOfMonth(today) ? startOfMonth(today) : lastMonth;
  return {
    from: addMonths(capped, -(months - 1)),
    to: endOfMonth(capped),
  };
}

/**
 * How a window draws its grid and steps its selection: a chosen range
 * borrows the fixed zoom nearest its length (years for two years and more,
 * months from four months, days below), so a range never needs a grid of
 * its own.
 */
export function zoomShape(
  zoom: TimelineZoom,
  window: TimeWindow,
): Exclude<TimelineZoom, "range"> {
  if (zoom !== "range") return zoom;
  const days = dayNumber(window.to) - dayNumber(window.from) + 1;
  if (days >= 2 * 365) return "all";
  if (days >= 120) return "year";
  return "quarter";
}

/**
 * Room at each end of the plot for what is drawn past a day's middle: the
 * arrowhead of a period still running (7 px) and a ringed or diamond mark on
 * the first or last day. The same on both sides, in pixels, never a share
 * of time.
 */
export const PLOT_GUTTER = 8;

/**
 * A linear map from calendar days to x over `[x0, x1]`. Without a gutter
 * the days `[from, to + 1)` fill it edge to edge. With one, the middle of
 * the first day sits `gutter` in from `x0` and the middle of the last day
 * `gutter` in from `x1`, so both ends carry the same small margin; when a
 * day is wider than two gutters the days fill the plot as before (half a
 * day is margin enough).
 */
export interface Scale {
  readonly x0: number;
  readonly x1: number;
  readonly fromDay: number;
  readonly toDay: number;
  /**
   * Where marks may sit: `x0` and `x1`, or with a gutter the middle of the
   * first and the last day. A mark of a bucket that reaches past the window
   * is held here, so it stays clear of the edge.
   */
  readonly markX0: number;
  readonly markX1: number;
  /** x of the start of a day (a key or a day number). */
  x: (day: string | number) => number;
  /** x of the middle of a day. */
  xMid: (day: string | number) => number;
  /** The day under an x position, clamped into the window. */
  dayAt: (x: number) => string;
}

export function createScale(
  window: TimeWindow,
  x0: number,
  x1: number,
  gutter = 0,
) {
  const fromDay = dayNumber(window.from);
  const toDay = dayNumber(window.to) + 1;
  const span = Math.max(1, toDay - fromDay);
  const width = Math.max(1, x1 - x0);
  const cell = width / span;
  const fill = span <= 1 || cell >= 2 * gutter || width <= 2 * gutter;
  const dayPx = fill ? cell : (width - 2 * gutter) / (span - 1);
  // x of the start of the first day.
  const start = fill ? x0 : x0 + gutter - dayPx / 2;
  const toNumber = (d: string | number) =>
    typeof d === "number" ? d : dayNumber(d);
  const x = (d: string | number) => start + (toNumber(d) - fromDay) * dayPx;
  return {
    x0,
    x1,
    fromDay,
    toDay,
    markX0: gutter > 0 ? x(fromDay + 0.5) : x0,
    markX1: gutter > 0 ? x(toDay - 0.5) : x1,
    x,
    xMid: (d: string | number) => x(toNumber(d) + 0.5),
    dayAt: (px: number) => {
      const raw = Math.floor(fromDay + (px - start) / dayPx);
      return dayKey(Math.min(toDay - 1, Math.max(fromDay, raw)));
    },
  } satisfies Scale;
}

/* ─── Text ────────────────────────────────────────────────────────────────── */

/** Estimated width of a label at `fontPx`. */
export function estimateTextWidth(text: string, fontPx = LABEL_FONT_PX) {
  return text.length * LABEL_CHAR_PX * (fontPx / LABEL_FONT_PX);
}

/** Occupied horizontal intervals on one text or bar line. */
export class LineOccupancy {
  private readonly lines = new Map<string, Array<[number, number]>>();

  /** True when `[a, b]` keeps `margin` from everything on `line`. */
  fits(line: string, a: number, b: number, margin = LABEL_MARGIN): boolean {
    for (const [c, d] of this.lines.get(line) ?? []) {
      if (a < d + margin && b > c - margin) return false;
    }
    return true;
  }

  add(line: string, a: number, b: number): void {
    const list = this.lines.get(line);
    if (list) list.push([a, b]);
    else this.lines.set(line, [[a, b]]);
  }

  /** Place `[a, b]` on `line` if it fits; report whether it did. */
  tryAdd(line: string, a: number, b: number, margin = LABEL_MARGIN) {
    if (!this.fits(line, a, b, margin)) return false;
    this.add(line, a, b);
    return true;
  }

  /**
   * How far right a text starting at `a` may run on `line`: up to `margin`
   * before the next thing that starts to its right. `a` itself when `a` lies
   * inside something, Infinity when nothing lies to its right. What ends
   * before `a` (the mark the text names) is the caller's `fits` to judge.
   */
  room(line: string, a: number, margin = LABEL_MARGIN): number {
    let limit = Infinity;
    for (const [c, d] of this.lines.get(line) ?? []) {
      if (c <= a && a < d) return a;
      if (c > a) limit = Math.min(limit, c - margin);
    }
    return limit;
  }
}

/** Air between a label and the next mark or label to its right. */
export const NEIGHBOUR_GAP = 12;

/** A label cut shorter than this many characters is left out instead. */
export const MIN_LABEL_CHARS = 6;

/**
 * A name on one row's line and a name above the next row's bar sit a few
 * pixels apart vertically: the two lines share a band. Whatever is placed on
 * one is written into the other too, so the two never stack two names over
 * each other ("Moved into a bigger flat" over "Away").
 */
export function shareBand(
  occ: LineOccupancy,
  row: number,
  where: "on" | "above",
  a: number,
  b: number,
): void {
  if (where === "on") occ.add(`${row + 1}:above`, a, b);
  else if (row > 0) occ.add(`${row - 1}:on`, a, b);
}

/**
 * Put `text` on `line` from `a`: whole when it keeps {@link NEIGHBOUR_GAP}
 * from the next thing to its right and `margin` from everything else, else
 * cut with an ellipsis to the room before that next thing, else not at all
 * (when even {@link MIN_LABEL_CHARS} characters would not fit). Returns the
 * text placed, or null.
 */
export function placeText(
  occ: LineOccupancy,
  line: string,
  a: number,
  text: string,
  right: number,
  margin = LABEL_MARGIN,
): string | null {
  if (!occ.fits(line, a, a, margin)) return null;
  const room = Math.min(right, occ.room(line, a, NEIGHBOUR_GAP));
  const width = estimateTextWidth(text);
  if (a + width <= room && occ.fits(line, a, a + width, margin)) {
    occ.add(line, a, a + width);
    return text;
  }
  const available = room - a;
  if (available < estimateTextWidth("x".repeat(MIN_LABEL_CHARS))) return null;
  const cut = fitText(text, available);
  const cutWidth = estimateTextWidth(cut);
  if (!occ.fits(line, a, a + cutWidth, margin)) return null;
  occ.add(line, a, a + cutWidth);
  return cut;
}

/**
 * A label that would run past the plot's right edge `right` from `a`, put
 * whole against that edge instead (its end on the edge, as an end-anchored
 * text), when that spot is free. Returns where it starts, or null when the
 * text fits from `a` anyway, is wider than the plot, or the spot is taken.
 */
export function placeInsideEdge(
  occ: LineOccupancy,
  line: string,
  a: number,
  text: string,
  x0: number,
  right: number,
  margin = LABEL_MARGIN,
): number | null {
  const width = estimateTextWidth(text);
  if (a + width <= right) return null;
  const start = right - width;
  if (start < x0) return null;
  return occ.tryAdd(line, start, right, margin) ? start : null;
}

/**
 * `text` cut to fit `maxWidth` at `fontPx`, with an ellipsis when it had to
 * be cut. Lane and value names sit in a fixed column; a long translation
 * must not run into the plot.
 */
export function fitText(
  text: string,
  maxWidth: number,
  fontPx = LABEL_FONT_PX,
) {
  if (estimateTextWidth(text, fontPx) <= maxWidth) return text;
  const perChar = LABEL_CHAR_PX * (fontPx / LABEL_FONT_PX);
  const keep = Math.max(1, Math.floor(maxWidth / perChar) - 1);
  return `${text.slice(0, keep).trimEnd()}…`;
}

/**
 * Words of `text` broken into lines that each fit `maxWidth`, or no lines
 * at all when a single word does not fit: a note that cannot be read whole
 * is better left out.
 */
export function wrapToWidth(
  text: string,
  maxWidth: number,
  fontPx = LABEL_FONT_PX,
) {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (
      last !== undefined &&
      estimateTextWidth(`${last} ${word}`, fontPx) <= maxWidth
    ) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      if (estimateTextWidth(word, fontPx) > maxWidth) return [];
      lines.push(word);
    }
  }
  return lines;
}

/**
 * A value line's name in the label column: one line when it fits, else two,
 * the second cut with an ellipsis if even two do not hold it. "Blood
 * pressure sys." read "Blood pressure sy…" on one line; on two it reads whole
 * in every bundle, and the value under it moves down one line.
 */
export function seriesNameLines(
  text: string,
  maxWidth: number,
  fontPx = LABEL_FONT_PX,
): string[] {
  if (estimateTextWidth(text, fontPx) <= maxWidth) return [text];
  const words = text.split(/\s+/);
  let first = "";
  let i = 0;
  for (; i < words.length; i++) {
    const next = first ? `${first} ${words[i]}` : words[i];
    if (estimateTextWidth(next, fontPx) > maxWidth) break;
    first = next;
  }
  // A first word longer than the column: one cut line, as before.
  if (first === "") return [fitText(text, maxWidth, fontPx)];
  const rest = words.slice(i).join(" ");
  return rest ? [first, fitText(rest, maxWidth, fontPx)] : [first];
}

/* ─── Grid ────────────────────────────────────────────────────────────────── */

export interface GridTick {
  key: string;
  x: number;
  /** Text above the grid line, or null for an unlabelled line. */
  label: string | null;
  /** Year lines (all), month lines (year, quarter) are major. */
  major: boolean;
}

export interface GridFormat {
  year: (key: string) => string;
  monthShort: (key: string) => string;
  monthYear: (key: string) => string;
}

/**
 * Vertical grid lines and their axis labels. A label that would touch its
 * neighbour (or the "today" label at the right) is dropped; the line stays.
 */
export function gridTicks(
  window: TimeWindow,
  zoom: Exclude<TimelineZoom, "range">,
  scale: Scale,
  fmt: GridFormat,
): GridTick[] {
  const ticks: GridTick[] = [];
  const months = monthsBetween(window.from, window.to);
  if (zoom === "all") {
    const pxPerYear = (scale.x1 - scale.x0) / Math.max(1, months.length / 12);
    for (const m of months) {
      if (m < window.from) continue;
      const month = Number(m.slice(5, 7));
      if (month === 1) {
        ticks.push({ key: m, x: scale.x(m), label: fmt.year(m), major: true });
      } else if (
        pxPerYear >= 240 &&
        (month === 4 || month === 7 || month === 10)
      ) {
        ticks.push({ key: m, x: scale.x(m), label: null, major: false });
      }
    }
  } else if (zoom === "year") {
    for (const m of months) {
      if (m < window.from) continue;
      const january = m.slice(5, 7) === "01";
      ticks.push({
        key: m,
        x: scale.x(m),
        label: january ? fmt.year(m) : fmt.monthShort(m),
        major: true,
      });
    }
  } else {
    for (const m of months) {
      if (m < window.from) continue;
      ticks.push({
        key: m,
        x: scale.x(m),
        label: fmt.monthYear(m),
        major: true,
      });
    }
    // Weekly minor lines, on Mondays.
    const fromDay = dayNumber(window.from);
    const toDay = dayNumber(window.to);
    // 1970-01-01 was a Thursday: day numbers with (n + 3) % 7 === 0 are Mondays.
    for (let d = fromDay; d <= toDay; d++) {
      if ((d + 3) % 7 !== 0) continue;
      const key = dayKey(d);
      if (key.endsWith("-01")) continue;
      ticks.push({ key, x: scale.x(d), label: null, major: false });
    }
    ticks.sort((a, b) => a.x - b.x);
  }

  // Labels sit right of their line; drop the ones that would collide.
  const occupancy = new LineOccupancy();
  return ticks.map((tick) => {
    if (tick.label === null) return tick;
    const a = tick.x + 6;
    const b = a + estimateTextWidth(tick.label, 12);
    if (b > scale.x1 || !occupancy.tryAdd("axis", a, b, 8)) {
      return { ...tick, label: null };
    }
    return tick;
  });
}

/**
 * Whether the "Today" label (right-aligned to the today line) fits on the
 * axis: inside the plot and clear of every year or month label. The axis
 * labels win; the dashed line says "today" on its own.
 */
export function todayLabelFits(
  ticks: readonly GridTick[],
  todayX: number,
  labelWidth: number,
  x0: number,
): boolean {
  const a = todayX - 4 - labelWidth;
  const b = todayX - 4;
  if (a < x0) return false;
  return ticks.every((tick) => {
    if (!tick.label) return true;
    const ta = tick.x + 6;
    const tb = ta + estimateTextWidth(tick.label, 12);
    return b + 6 <= ta || a >= tb + 6;
  });
}

/* ─── Lanes ───────────────────────────────────────────────────────────────── */

/** Point shapes, one per kind; colour is never the only difference. */
export type PointShape =
  "dot" | "diamond" | "square" | "tick" | "ring" | "doseMark";

const POINT_SHAPE: Partial<Record<TimelineItemKind, PointShape>> = {
  lifeEvent: "diamond",
  vaccination: "dot",
  visit: "dot",
  procedure: "square",
  labDay: "ring",
  seizureDay: "diamond",
  document: "tick",
};

export interface PlacedSpan {
  item: TimelineItem;
  row: number;
  y: number;
  xStart: number;
  xEnd: number;
  /** Started before the window: drawn with a fade at the left edge. */
  clippedLeft: boolean;
  /** A pause, drawn as an outlined gap over the period it interrupts. */
  pause: boolean;
  /**
   * One dose's piece of a medication's stretch (`medication-rows.ts`): the
   * dose it carries, the dose change it begins with, and whether it is the
   * stretch's first or last piece (only the first draws an unknown start,
   * only the last an open end).
   */
  segment?: {
    /** The piece's first and last day; `end` null while it runs on. */
    start: string;
    end: string | null;
    dose: string | null;
    change: TimelineItem | null;
    first: boolean;
    last: boolean;
  };
}

export interface PlacedPoint {
  item: TimelineItem;
  row: number;
  y: number;
  x: number;
  shape: PointShape;
}

export interface PlacedLabel {
  itemId: string;
  text: string;
  x: number;
  y: number;
  /** The person's own life events read as content; other labels as meta. */
  strong: boolean;
}

export interface LaneLayout {
  key: TimelineLaneKey;
  top: number;
  height: number;
  rows: number;
  spans: PlacedSpan[];
  points: PlacedPoint[];
  labels: PlacedLabel[];
}

/** A span is anything with an end or still open; the rest are points. */
export function isSpan(item: TimelineItem): boolean {
  return item.open || (item.end !== null && item.end !== item.start);
}

function inWindow(item: TimelineItem, window: TimeWindow): boolean {
  if (item.start > window.to) return false;
  if (isSpan(item)) {
    return item.open || (item.end ?? item.start) >= window.from;
  }
  return item.start >= window.from;
}

interface LaneInput {
  lane: TimelineLane;
  top: number;
}

/**
 * Lay out one lane: rows for the periods (first row that is free), points on
 * their own row above them, then the labels in priority order through one
 * occupancy map. The medications lane is laid out per medication
 * ({@link layoutMedicationLane}).
 */
export function layoutLane(
  { lane, top }: LaneInput,
  window: TimeWindow,
  scale: Scale,
  options: {
    /** How an item reads (`item-words.ts`): codes worded, never raw. */
    words: ItemWordsFn;
    startMissing: string;
    today: string;
  },
): LaneLayout {
  if (lane.key === "medications") {
    return layoutMedicationLane(
      lane.key,
      top,
      lane.items,
      window,
      scale,
      options,
    );
  }
  const visible = lane.items.filter((item) => inWindow(item, window));
  const pointItems = visible.filter((item) => !isSpan(item));
  const spanItems = visible
    .filter((item) => isSpan(item))
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  // Points take the first row(s); procedures sit on a second point row so
  // their names never cover the plain visits.
  const hasProcedures = pointItems.some((p) => p.kind === "procedure");
  const hasPlainPoints = pointItems.some((p) => p.kind !== "procedure");
  const pointRows = (hasPlainPoints ? 1 : 0) + (hasProcedures ? 1 : 0);
  const procedureRow = hasPlainPoints ? 1 : 0;

  const rowY = (row: number) => top + LANE_PAD_TOP + row * ROW_HEIGHT;
  const todayX = openEndX(scale, options.today);

  // Period packing: the first row whose last bar ended before this one.
  const rowEnds: number[] = [];
  const spans: PlacedSpan[] = [];
  for (const item of spanItems) {
    const rawStart = scale.x(item.start);
    const clippedLeft = rawStart < scale.x0;
    const xStart = Math.max(scale.x0, rawStart);
    const lead = item.startKnown ? 0 : UNKNOWN_START_LEAD;
    const endX = item.end
      ? scale.x(dayNumber(item.end) + 1)
      : Math.min(scale.x1, todayX);
    const xEnd = Math.min(scale.x1, Math.max(xStart + 4, endX));
    let row = rowEnds.findIndex((end) => end + BAR_GAP <= xStart - lead);
    if (row === -1) {
      row = rowEnds.length;
      rowEnds.push(xEnd);
    } else {
      rowEnds[row] = xEnd;
    }
    spans.push({
      item,
      row: row + pointRows,
      y: rowY(row + pointRows),
      xStart,
      xEnd,
      clippedLeft,
      pause: false,
    });
  }

  const points: PlacedPoint[] = [];
  for (const item of pointItems) {
    const row = item.kind === "procedure" ? procedureRow : 0;
    points.push({
      item,
      row,
      y: rowY(row),
      x: scale.xMid(item.start),
      shape: POINT_SHAPE[item.kind] ?? "dot",
    });
  }

  const rows = Math.max(1, pointRows + rowEnds.length);
  const height = LANE_PAD_TOP + (rows - 1) * ROW_HEIGHT + LANE_PAD_BOTTOM;

  const labels = placeLabels(
    spans,
    points,
    scale,
    options.words,
    options.startMissing,
  );
  return { key: lane.key, top, height, rows, spans, points, labels };
}

/**
 * Where a period still running ends: at the today line, or at the middle of
 * the window's last day when today lies past it, so its arrowhead stays in
 * the plot's gutter.
 */
function openEndX(scale: Scale, today: string): number {
  return Math.min(scale.xMid(today), scale.markX1);
}

/** Air between two dose pieces of one bar, so the cut reads as a cut. */
const SEGMENT_GAP = 1.5;

/**
 * The medications lane: one row per medication (`medication-rows.ts`),
 * oldest first, for every medication with something inside the window.
 * Each stretch it was taken is drawn in pieces, one per dose, a pause lies
 * over the stretch as a gap, a one-time medication is a point and a dose
 * change outside every stretch keeps its own mark.
 *
 * A medication is grouped from all its items, not only the ones inside the
 * window: the dose of a piece that runs into the window was set by a dose
 * change that may lie before it.
 */
function layoutMedicationLane(
  key: TimelineLaneKey,
  top: number,
  items: readonly TimelineItem[],
  window: TimeWindow,
  scale: Scale,
  options: { words: ItemWordsFn; startMissing: string; today: string },
): LaneLayout {
  const groups = medicationGroups(items).filter((group) =>
    [...group.periods, ...group.points, ...group.pauses, ...group.doses].some(
      (item) => inWindow(item, window),
    ),
  );
  const rowY = (row: number) => top + LANE_PAD_TOP + row * ROW_HEIGHT;
  const todayX = openEndX(scale, options.today);
  const endX = (end: string | null) =>
    Math.min(scale.x1, end ? scale.x(dayNumber(end) + 1) : todayX);

  const spans: PlacedSpan[] = [];
  const points: PlacedPoint[] = [];
  groups.forEach((group, row) => {
    const y = rowY(row);
    for (const period of group.periods) {
      const pieces = doseSegments(group, period);
      pieces.forEach((piece, i) => {
        const rawStart = scale.x(piece.start);
        const rawEnd = endX(piece.end);
        if (rawStart >= scale.x1 || rawEnd <= scale.x0) return;
        const xStart = Math.max(scale.x0, rawStart) + (i > 0 ? SEGMENT_GAP : 0);
        spans.push({
          item: period,
          row,
          y,
          xStart,
          xEnd: Math.min(scale.x1, Math.max(xStart + 4, rawEnd)),
          clippedLeft: rawStart < scale.x0,
          pause: false,
          segment: {
            start: piece.start,
            end: piece.end,
            dose: doseText(period, piece.dose, options.words),
            change: piece.change,
            first: piece.first,
            last: piece.last,
          },
        });
      });
    }
    for (const pause of group.pauses) {
      if (!isSpan(pause) || !inWindow(pause, window)) continue;
      const xStart = Math.max(scale.x0, scale.x(pause.start));
      spans.push({
        item: pause,
        row,
        y,
        xStart,
        xEnd: Math.max(xStart + 4, endX(pause.end)),
        clippedLeft: false,
        pause: true,
      });
    }
    for (const point of group.points) {
      if (!inWindow(point, window)) continue;
      points.push({
        item: point,
        row,
        y,
        x: scale.xMid(point.start),
        shape: "dot",
      });
    }
    for (const dose of strayDoses(group)) {
      if (!inWindow(dose, window)) continue;
      points.push({
        item: dose,
        row,
        y,
        x: scale.xMid(dose.start),
        shape: "doseMark",
      });
    }
  });

  const rows = Math.max(1, groups.length);
  const height = LANE_PAD_TOP + (rows - 1) * ROW_HEIGHT + LANE_PAD_BOTTOM;
  const labels = placeMedicationLabels(
    groups,
    spans,
    points,
    scale,
    options.words,
    options.startMissing,
  );
  return { key, top, height, rows, spans, points, labels };
}

/**
 * A medication's labels: its name once per row, with the dose of the piece
 * it stands over ("Mounjaro 2.5 mg"), above the first piece, else right of
 * the last, else left of the first; then the dose of every later piece above
 * where it begins ("5 mg"), then pauses and stray dose marks, each only
 * where it fits.
 */
function placeMedicationLabels(
  groups: readonly MedicationGroup[],
  spans: readonly PlacedSpan[],
  points: readonly PlacedPoint[],
  scale: Scale,
  words: ItemWordsFn,
  startMissing: string,
): PlacedLabel[] {
  const occ = new LineOccupancy();
  const line = (row: number, where: "on" | "above") => `${row}:${where}`;
  for (const s of spans) {
    const lead =
      s.segment?.first && !s.item.startKnown ? UNKNOWN_START_LEAD : 0;
    const arrow = s.item.open && (s.segment?.last ?? true) ? 7 : 0;
    occ.add(line(s.row, "on"), s.xStart - lead, s.xEnd + arrow);
    // A name above the bar ends before the bar's own arrow head.
    if (arrow) occ.add(line(s.row, "above"), s.xEnd - 2, s.xEnd + 9);
  }
  for (const p of points) {
    const half = GLYPH_HALF_WIDTH[p.shape];
    occ.add(line(p.row, "on"), p.x - half, p.x + half);
  }
  const labels: PlacedLabel[] = [];
  const place = (
    id: string,
    row: number,
    where: "on" | "above",
    a: number,
    y: number,
    text: string,
    margin = LABEL_MARGIN,
  ) => {
    if (a < scale.x0) return false;
    // A name above a bar near the right edge moves left, whole, to end on
    // the edge instead of being cut there.
    const inside =
      where === "above"
        ? placeInsideEdge(
            occ,
            line(row, where),
            a,
            text,
            scale.x0,
            scale.x1 - 2,
            margin,
          )
        : null;
    const placed =
      inside !== null
        ? text
        : placeText(occ, line(row, where), a, text, scale.x1 - 2, margin);
    if (placed === null) return false;
    const x = inside ?? a;
    shareBand(occ, row, where, x, x + estimateTextWidth(placed));
    labels.push({
      itemId: id,
      text: placed,
      x,
      y: where === "above" ? y - 7 : y + 4,
      strong: false,
    });
    return true;
  };

  groups.forEach((group, row) => {
    const pieces = spans.filter((s) => s.row === row && !s.pause);
    const marks = points.filter((p) => p.row === row);
    const first = pieces[0];
    if (first) {
      const named = itemLine(
        { ...first.item, label: group.label, sub: first.segment?.dose ?? null },
        words,
        startMissing,
      );
      const last = pieces[pieces.length - 1];
      const a = first.xStart + (first.clippedLeft ? 26 : 2);
      const placed =
        place(first.item.id, row, "above", a, first.y, named) ||
        place(
          first.item.id,
          row,
          "on",
          last.xEnd + 6 + (last.item.open ? 7 : 0),
          last.y,
          named,
          BESIDE_MARGIN,
        ) ||
        place(
          first.item.id,
          row,
          "on",
          first.xStart - 6 - estimateTextWidth(named),
          first.y,
          named,
          BESIDE_MARGIN,
        );
      // A later stretch that starts over with a dose of its own says so.
      let shown = placed ? (first.segment?.dose ?? null) : null;
      for (const piece of pieces.slice(1)) {
        const dose = piece.segment?.dose ?? null;
        if (!dose || dose === shown) continue;
        if (place(piece.item.id, row, "above", piece.xStart + 2, piece.y, dose))
          shown = dose;
      }
    } else if (marks[0]) {
      const mark = marks[0];
      const named = itemLine(
        { ...mark.item, label: group.label },
        words,
        startMissing,
      );
      place(
        mark.item.id,
        row,
        "on",
        mark.x + GLYPH_HALF_WIDTH[mark.shape] + BESIDE_MARGIN + 1,
        mark.y,
        named,
        BESIDE_MARGIN,
      );
    }
    for (const pause of spans.filter((s) => s.row === row && s.pause)) {
      place(
        pause.item.id,
        row,
        "above",
        pause.xStart + 2,
        pause.y,
        words(pause.item).label,
      );
    }
    for (const mark of marks.filter((p) => p.shape === "doseMark")) {
      const dose = words(mark.item).sub;
      if (dose) place(mark.item.id, row, "above", mark.x + 2, mark.y, dose);
    }
  });
  return labels;
}

/**
 * Labels through one occupancy map per text line. Bars and point glyphs are
 * registered first as obstacles, so a label never covers a mark either.
 *
 * Priority: open periods (they define the lane), life events, procedures,
 * closed periods from the longest down.
 */
function placeLabels(
  spans: PlacedSpan[],
  points: PlacedPoint[],
  scale: Scale,
  words: ItemWordsFn,
  startMissing: string,
): PlacedLabel[] {
  const occ = new LineOccupancy();
  const line = (row: number, where: "on" | "above") => `${row}:${where}`;
  for (const s of spans) {
    const lead = s.item.startKnown ? 0 : UNKNOWN_START_LEAD;
    // An open period ends in a small arrow head past its last day; a name
    // above the bar keeps clear of it too.
    occ.add(line(s.row, "on"), s.xStart - lead, s.xEnd + (s.item.open ? 7 : 0));
    if (s.item.open) occ.add(line(s.row, "above"), s.xEnd - 2, s.xEnd + 9);
  }
  for (const p of points) {
    const half = GLYPH_HALF_WIDTH[p.shape];
    occ.add(line(p.row, "on"), p.x - half, p.x + half);
  }

  const labels: PlacedLabel[] = [];
  const fitsCard = (a: number, b: number) => a >= scale.x0 && b <= scale.x1 - 2;

  const openSpans = spans.filter((s) => s.item.open);
  const closedSpans = spans
    .filter((s) => !s.item.open)
    .sort((a, b) => b.xEnd - b.xStart - (a.xEnd - a.xStart));

  const aboveLabel = (s: PlacedSpan, text: string) => {
    const a = s.xStart + (s.clippedLeft ? 26 : 2);
    if (a < scale.x0) return false;
    const inside = placeInsideEdge(
      occ,
      line(s.row, "above"),
      a,
      text,
      scale.x0,
      scale.x1 - 2,
    );
    const placed =
      inside !== null
        ? text
        : placeText(occ, line(s.row, "above"), a, text, scale.x1 - 2);
    if (placed === null) return false;
    const x = inside ?? a;
    shareBand(occ, s.row, "above", x, x + estimateTextWidth(placed));
    labels.push({
      itemId: s.item.id,
      text: placed,
      x,
      y: s.y - 7,
      strong: false,
    });
    return true;
  };
  const rightLabel = (
    id: string,
    row: number,
    x: number,
    y: number,
    text: string,
    strong: boolean,
    cutAtEdge = true,
  ) => {
    const a = x;
    if (a < scale.x0) return false;
    // Against the right edge a name first tries the other side whole.
    if (!cutAtEdge && a + estimateTextWidth(text) > scale.x1 - 2) return false;
    // The label already keeps its own distance from the mark it names, so a
    // smaller margin behind it; ahead of it, it keeps a full gap from the
    // next mark, or is cut short, or left out.
    const placed = placeText(
      occ,
      line(row, "on"),
      a,
      text,
      scale.x1 - 2,
      BESIDE_MARGIN,
    );
    if (placed === null) return false;
    shareBand(occ, row, "on", a, a + estimateTextWidth(placed));
    labels.push({ itemId: id, text: placed, x: a, y: y + 4, strong });
    return true;
  };

  const leftLabel = (
    id: string,
    row: number,
    xRight: number,
    y: number,
    text: string,
    strong: boolean,
  ) => {
    const b = xRight;
    const a = b - estimateTextWidth(text);
    if (!fitsCard(a, b)) return false;
    if (!occ.tryAdd(line(row, "on"), a, b, BESIDE_MARGIN)) return false;
    shareBand(occ, row, "on", a, b);
    labels.push({ itemId: id, text, x: a, y: y + 4, strong });
    return true;
  };

  for (const s of openSpans) {
    aboveLabel(s, itemLine(s.item, words, startMissing));
  }
  // A point's name starts just clear of its own glyph.
  const besideGlyph = (p: PlacedPoint) =>
    p.x + GLYPH_HALF_WIDTH[p.shape] + BESIDE_MARGIN + 1;
  const leftOfGlyph = (p: PlacedPoint) =>
    p.x - GLYPH_HALF_WIDTH[p.shape] - BESIDE_MARGIN - 1;
  for (const kind of ["lifeEvent", "procedure"] as const) {
    const strong = kind === "lifeEvent";
    for (const p of points.filter((p) => p.item.kind === kind)) {
      const { label } = words(p.item);
      if (
        rightLabel(p.item.id, p.row, besideGlyph(p), p.y, label, strong, false)
      )
        continue;
      if (leftLabel(p.item.id, p.row, leftOfGlyph(p), p.y, label, strong))
        continue;
      rightLabel(p.item.id, p.row, besideGlyph(p), p.y, label, strong);
    }
  }
  // A period's name goes right of its bar, else above it, else left of it.
  // A name already shown on the same row (a winter course every year) is
  // shown once: the repeats read as the same thing again.
  const shownOnRow = new Set<string>();
  for (const s of closedSpans.sort((a, b) => a.xStart - b.xStart)) {
    const text = itemLine(s.item, words, startMissing);
    const rowKey = `${s.row}:${text}`;
    if (shownOnRow.has(rowKey)) continue;
    const strong = s.item.kind === "lifeEvent";
    const placed =
      rightLabel(s.item.id, s.row, s.xEnd + 6, s.y, text, strong, false) ||
      aboveLabel(s, text) ||
      leftLabel(s.item.id, s.row, s.xStart - 6, s.y, text, strong) ||
      rightLabel(s.item.id, s.row, s.xEnd + 6, s.y, text, strong);
    if (placed) shownOnRow.add(rowKey);
  }
  // A labelled point with no room left is simply drawn without its name.
  return labels;
}

/* ─── Whole chart ─────────────────────────────────────────────────────────── */

export interface TimelineLayout {
  width: number;
  height: number;
  scale: Scale;
  lanes: LaneLayout[];
  seriesTop: number;
  series: SeriesLayout[];
  /** The lab lines, below the value lines (#1299). */
  labSeries: LabSeriesLayout[];
}

/** Width of the lane-name column at a given chart width. */
export function labelColumnWidth(width: number): number {
  return width >= 600 ? 164 : 140;
}

export function layoutTimeline(input: {
  width: number;
  window: TimeWindow;
  lanes: readonly TimelineLane[];
  series: readonly TimelineSeries[];
  /** Lab lines, drawn under the value lines; none by default. */
  labSeries?: readonly TimelineLabSeries[];
  bucket: TimelineBucket;
  words: ItemWordsFn;
  startMissing: string;
  today: string;
}): TimelineLayout {
  const x0 = labelColumnWidth(input.width);
  const scale = createScale(input.window, x0, input.width, PLOT_GUTTER);
  let top = AXIS_HEIGHT;
  const lanes: LaneLayout[] = [];
  for (const key of LANE_ORDER) {
    const lane = input.lanes.find((l) => l.key === key);
    if (!lane) continue;
    const layout = layoutLane({ lane, top }, input.window, scale, {
      words: input.words,
      startMissing: input.startMissing,
      today: input.today,
    });
    // An empty lane is not drawn at all.
    if (layout.spans.length === 0 && layout.points.length === 0) continue;
    lanes.push(layout);
    top += layout.height;
  }
  const labInput = input.labSeries ?? [];
  const seriesTop =
    top + (input.series.length + labInput.length > 0 ? SERIES_GAP : 0);
  const series = layoutSeries(
    input.series,
    seriesTop,
    input.window,
    scale,
    input.bucket,
  );
  const labSeries = layoutLabSeries(
    labInput,
    seriesRowsEnd(series, seriesTop),
    input.window,
    scale,
  );
  const height = seriesRowsEnd(labSeries, seriesRowsEnd(series, seriesTop)) + 4;
  return {
    width: input.width,
    height,
    scale,
    lanes,
    seriesTop,
    series,
    labSeries,
  };
}

/* ─── Interaction ─────────────────────────────────────────────────────────── */

/**
 * The date a pointer at (x, y) selects: the date of a mark within reach, the
 * start of a period it lands on, otherwise the day under the pointer.
 */
export function dateAtPointer(
  layout: TimelineLayout,
  x: number,
  y: number,
): string {
  let best: { distance: number; date: string } | null = null;
  for (const lane of layout.lanes) {
    if (y < lane.top || y > lane.top + lane.height) continue;
    for (const p of lane.points) {
      const distance = Math.hypot(p.x - x, (p.y - y) / 2);
      if (distance <= HIT_SLOP && (!best || distance < best.distance)) {
        best = { distance, date: p.item.start };
      }
    }
    if (best) return best.date;
    for (const s of lane.spans) {
      if (
        Math.abs(s.y - y) <= HIT_SLOP &&
        x >= s.xStart - 2 &&
        x <= s.xEnd + 2
      ) {
        // A dose's piece of a bar selects the day that dose began.
        const start = s.segment?.change?.start ?? s.item.start;
        const startInside = start >= layout.scale.dayAt(layout.scale.x0);
        return startInside ? start : layout.scale.dayAt(x);
      }
    }
  }
  return layout.scale.dayAt(x);
}

/**
 * The selection after an arrow key: a day in `quarter`, a month in `year`,
 * a year in `all`, never past `today` and never before `floor`.
 */
export function stepSelection(
  current: string,
  direction: -1 | 1,
  zoom: Exclude<TimelineZoom, "range">,
  today: string,
  floor: string,
): string {
  let next: string;
  if (zoom === "quarter") next = dayKey(dayNumber(current) + direction);
  else if (zoom === "year") next = addMonths(current, direction);
  else next = addMonths(current, 12 * direction);
  if (next > today) return today;
  if (next < floor) return floor;
  return next;
}

/**
 * What the selection bar names for the period `[from, to]` (the bucket that
 * holds the selected day): everything that happens, starts or ends in it,
 * and every closed period that runs through it. A period that has been open
 * since before the period (a chronic condition, a standing medication, an
 * allergy) is the backdrop of every period and is left out, as are
 * documents, which the day lists with their visit. Lane order kept. The
 * same rule holds for a week, a month and a quarter. A medication is one
 * entry however many of its items touch the period
 * (`medicationPeriodItem`), so a course and its medication never read as
 * two.
 */
export function itemsInPeriod(
  lanes: readonly TimelineLane[],
  from: string,
  to: string,
  today: string,
): Array<{ lane: TimelineLaneKey; item: TimelineItem; through: boolean }> {
  const out: Array<{
    lane: TimelineLaneKey;
    item: TimelineItem;
    through: boolean;
  }> = [];
  for (const key of LANE_ORDER) {
    if (key === "documents") continue;
    const lane = lanes.find((l) => l.key === key);
    if (!lane) continue;
    if (key === "medications") {
      for (const group of medicationGroups(lane.items)) {
        const item = medicationPeriodItem(group, from, to, today);
        if (!item) continue;
        const end = item.open ? today : (item.end ?? item.start);
        out.push({
          lane: key,
          item,
          through: item.start < from && !item.open && end > to,
        });
      }
      continue;
    }
    for (const item of lane.items) {
      const end = item.open ? today : (item.end ?? item.start);
      if (item.start > to || end < from) continue;
      const startsInside = item.start >= from;
      if (item.open && !startsInside) continue;
      const endsInside = !item.open && end <= to;
      out.push({ lane: key, item, through: !startsInside && !endsInside });
    }
  }
  return out;
}

/**
 * The day to select before anyone has picked one: the latest day inside
 * `window` (and not after today) that the selection bar has something for,
 * so the bar opens on the newest bucket with data, never on an empty one.
 * A lane entry counts on the last day `itemsInPeriod` would name it (an open
 * period on its start, a closed one on its end); a value line counts on the
 * first day of its newest bucket. Null when the window holds nothing.
 */
export function latestDataDate(
  timeline: {
    lanes: readonly TimelineLane[];
    series: readonly TimelineSeries[];
    labSeries?: readonly TimelineLabSeries[];
  },
  today: string,
  window: TimeWindow,
): string | null {
  const last = window.to < today ? window.to : today;
  let best: string | null = null;
  const consider = (day: string) => {
    if (day < window.from || day > last) return;
    if (!best || day > best) best = day;
  };
  for (const lane of timeline.lanes) {
    if (lane.key === "documents") continue;
    for (const item of lane.items) {
      if (item.start > last) continue;
      if (item.open) {
        consider(item.start);
        continue;
      }
      const end = item.end ?? item.start;
      // A closed period still running past the window's end is named in
      // every bucket up to it; its last named day here is the window's end.
      consider(end > last ? last : end);
    }
  }
  for (const series of timeline.series) {
    for (const point of series.points) consider(point.t);
  }
  // A lab reading counts on its own day.
  for (const series of timeline.labSeries ?? []) {
    for (const point of series.points) consider(point.date);
  }
  return best;
}
