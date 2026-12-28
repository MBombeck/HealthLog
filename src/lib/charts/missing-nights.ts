/**
 * The nights a daily series does not have, as points without a value.
 *
 * A chart places its points by position, so a missing day leaves no trace:
 * the line runs on from the day before. For a sleep apnea figure that line
 * would claim a night nobody knows anything about. Each missing day between
 * two points becomes a point of its own, and the line is drawn with a break
 * there (`seriesLayers`).
 */
import { isPapType } from "@/lib/sleep/pap-nights";

const DAY_MS = 86_400_000;

/** Whether a series breaks at a missing day instead of running over it. */
export function breaksAtMissingDays(type: string): boolean {
  return isPapType(type);
}

/**
 * `points` (daily, oldest first, each on noon UTC of its day) with one empty
 * point per missing day; unchanged when one of `types` runs over them.
 */
export function withMissingNights<
  T extends { date: string; timestamp: number },
>(
  points: readonly T[],
  types: readonly string[],
  labelOf: (at: Date) => string,
): Array<T | { date: string; timestamp: number }> {
  if (types.length === 0 || !types.every(breaksAtMissingDays)) {
    return [...points];
  }
  const out: Array<T | { date: string; timestamp: number }> = [];
  for (const point of points) {
    const last = out.at(-1);
    if (last) {
      for (
        let at = last.timestamp + DAY_MS;
        at < point.timestamp - DAY_MS / 2;
        at += DAY_MS
      ) {
        out.push({ date: labelOf(new Date(at)), timestamp: at });
      }
    }
    out.push(point);
  }
  return out;
}
