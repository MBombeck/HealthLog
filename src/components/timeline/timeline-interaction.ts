/**
 * What a pointer, a key and the selection bar ask of the laid-out timeline:
 * the date under a pointer, the next selection after an arrow key, the
 * entries a period names, and the day to select before anyone picked one.
 */
import type {
  TimelineItem,
  TimelineLabSeries,
  TimelineLane,
  TimelineLaneKey,
  TimelineSeries,
  TimelineZoom,
} from "@/lib/day/contract";

import { medicationGroups, medicationPeriodItem } from "./medication-rows";
import { addMonths, dayKey, dayNumber } from "./timeline-dates";
import {
  HIT_SLOP,
  LANE_ORDER,
  type TimelineLayout,
  type TimeWindow,
} from "./timeline-geometry";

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
