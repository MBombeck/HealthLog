/**
 * Whether a line of the timeline really rose or fell over the span shown:
 * the days at its start against the days at its end, by the one rule for a
 * direction (`levelDirection`). Up to thirty days on each side, as many as
 * the dashboard's month comparison takes, and never more than half the
 * span, so the two sides never share a day. A value measured about once a
 * week does not fill seven days in a month: on a long span it is read again
 * over up to a quarter of it. A line that rose and has come back since has
 * not risen over the span: its last seven days must still lie past the
 * smallest change worth naming on that side of the start.
 */
import type { TimelineDirection } from "@/lib/day/contract";
import {
  DIRECTION_MIN_DAYS,
  levelDirection,
  smallestChange,
} from "@/lib/insights/derived/level-change";
import { mean } from "@/lib/stats/central";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";

import { comparableDays, readSeriesDays } from "./day-cells";
import type { TimelineAccess } from "./lanes";

const SIDE_DAYS = 30;
/** The longest side a sparsely measured value is read over. */
const SPARSE_SIDE_DAYS = 91;

interface Side {
  from: string;
  to: string;
}

/**
 * Both ends of `[from, to]`; null when the span is too short for a rule.
 * `sparse` gives the longer ends for a value with too few days in a month.
 */
export function directionSides(
  from: string,
  to: string,
  today: string,
  sparse = false,
): { start: Side; end: Side } | null {
  const last = to < today ? to : today;
  const span = daysBetweenDateKeys(from, last) + 1;
  const most = sparse
    ? Math.max(SIDE_DAYS, Math.min(SPARSE_SIDE_DAYS, Math.floor(span / 4)))
    : SIDE_DAYS;
  const days = Math.min(most, Math.floor(span / 2));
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
  const { today, ...rest } = args;
  const out = new Map<string, TimelineDirection>();
  /** Reads both ends of `keys`; returns those with too few days there. */
  const look = async (
    keys: readonly string[],
    sides: NonNullable<ReturnType<typeof directionSides>>,
  ): Promise<string[]> => {
    const read = (side: Side) =>
      readSeriesDays({ ...rest, keys, ...side, withoutUnits: true });
    const [start, end] = await Promise.all([
      read(sides.start),
      read(sides.end),
    ]);
    return start.flatMap((series) => {
      const later = end.find((s) => s.key === series.key);
      if (!later) return [];
      const before = comparableDays(series, sides.start, today);
      const after = comparableDays(later, sides.end, today);
      if (Math.min(before.length, after.length) < DIRECTION_MIN_DAYS)
        return [series.key];
      const direction = heldDirection(series.key, before, after);
      if (direction) out.set(series.key, direction);
      return [];
    });
  };
  const sides = directionSides(args.from, args.to, today);
  if (!sides) return out;
  const sparse = await look(args.keys, sides);
  const wide = directionSides(args.from, args.to, today, true);
  if (sparse.length > 0 && wide && wide.start.to !== sides.start.to)
    await look(sparse, wide);
  return out;
}

/** The direction the last seven days still hold; null without one. */
function heldDirection(
  key: string,
  before: readonly number[],
  after: readonly number[],
): TimelineDirection | null {
  const direction = levelDirection(key, before, after);
  if (direction === "same") return null;
  const from = mean(before)!;
  const now = mean(after.slice(-DIRECTION_MIN_DAYS))! - from;
  const past = direction === "up" ? now : -now;
  // The same hair of tolerance as the rule's own.
  return past > 0 && past >= smallestChange(key, from) - 1e-9
    ? direction
    : null;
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
