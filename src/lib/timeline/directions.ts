/**
 * Whether a line of the timeline really rose or fell over the span shown:
 * the days at its start against the days at its end, by the one rule for a
 * direction (`levelDirection`). Up to thirty days on each side, as many as
 * the dashboard's month comparison takes, and never more than half the
 * span, so the two sides never share a day. A line that rose and has come
 * back since has not risen over the span: its last seven days must still
 * lie on that side of the start.
 */
import type { TimelineDirection } from "@/lib/day/contract";
import {
  DIRECTION_MIN_DAYS,
  levelDirection,
} from "@/lib/insights/derived/level-change";
import { mean } from "@/lib/stats/central";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";

import { comparableDays, readSeriesDays } from "./day-cells";
import type { TimelineAccess } from "./lanes";

const SIDE_DAYS = 30;

interface Side {
  from: string;
  to: string;
}

/** Both ends of `[from, to]`; null when the span is too short for a rule. */
export function directionSides(
  from: string,
  to: string,
  today: string,
): { start: Side; end: Side } | null {
  const last = to < today ? to : today;
  const half = Math.floor((daysBetweenDateKeys(from, last) + 1) / 2);
  const days = Math.min(SIDE_DAYS, half);
  if (days < DIRECTION_MIN_DAYS) return null;
  return {
    start: { from, to: shiftDateKey(from, days - 1) },
    end: { from: shiftDateKey(last, 1 - days), to: last },
  };
}

/** Series key to its direction; a line without a real change is not in it. */
export async function loadDirections(args: {
  recordId: string;
  keys: readonly string[];
  from: string;
  to: string;
  today: string;
  tz: string;
  access: TimelineAccess;
}): Promise<Map<string, TimelineDirection>> {
  const { recordId, keys, today, tz, access } = args;
  const out = new Map<string, TimelineDirection>();
  const sides = directionSides(args.from, args.to, today);
  if (!sides) return out;
  const read = (side: Side) =>
    readSeriesDays({ recordId, keys, ...side, tz, access, withoutUnits: true });
  const [start, end] = await Promise.all([read(sides.start), read(sides.end)]);
  for (const series of start) {
    const later = end.find((s) => s.key === series.key);
    if (!later) continue;
    const before = comparableDays(series, sides.start, today);
    const after = comparableDays(later, sides.end, today);
    const direction = levelDirection(series.key, before, after);
    if (direction === "same") continue;
    const now = mean(after.slice(-DIRECTION_MIN_DAYS))! - mean(before)!;
    if (direction === "up" ? now > 0 : now < 0) {
      out.set(series.key, direction);
    }
  }
  return out;
}

/** The lines with their direction, where they have one. */
export function withDirections<T extends { key: string }>(
  series: readonly T[],
  directions: ReadonlyMap<string, TimelineDirection>,
): (T & { direction?: TimelineDirection })[] {
  return series.map((s) => {
    const direction = directions.get(s.key);
    return direction ? { ...s, direction } : s;
  });
}
