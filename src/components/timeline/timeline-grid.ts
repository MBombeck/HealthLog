/**
 * The timeline's vertical grid: where its year, month and week lines fall,
 * which of them carry a label, and whether the "Today" label fits beside
 * them. Pure, like the rest of the geometry it reads from.
 */
import type { TimelineZoom } from "@/lib/day/contract";
import { type IsoWeekday, weekStartOfDateKey } from "@/lib/week-start";

import { dayKey, dayNumber, monthsBetween } from "./timeline-dates";
import { estimateTextWidth } from "./label-text";
import {
  LineOccupancy,
  type Scale,
  type TimeWindow,
} from "./timeline-geometry";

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
  /** First day of the timeline's weeks, where the weekly lines fall. */
  weekStart: IsoWeekday;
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
    // Weekly minor lines, on the first day of each of the timeline's weeks.
    const fromDay = dayNumber(window.from);
    const toDay = dayNumber(window.to);
    for (let d = fromDay; d <= toDay; d++) {
      const key = dayKey(d);
      if (weekStartOfDateKey(key, fmt.weekStart) !== key) continue;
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
