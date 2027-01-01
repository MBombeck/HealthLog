/**
 * Whether the level of a value really changed between two stretches of days,
 * and which way. One rule for every surface that compares two stretches of
 * the same value.
 *
 * A difference of two means counts as a change only when it clears two bars:
 *
 *   - the smallest change worth naming for that value: `CHANGEPOINT_FLOORS`,
 *     the limits the changepoint reader uses. A value without one there takes
 *     its own day-to-day wobble (`minimumBandHalfWidth`), and a value without
 *     a scale of its own (a day total, a night, a mood, a symptom, an own
 *     metric) five percent of its earlier level;
 *   - twice the uncertainty of the difference, from the scatter of the days
 *     and how many there are. The scatter is the larger of the scaled MAD, as
 *     the usual range uses, and the standard deviation with each end's tenth
 *     drawn in: a mood or a count that mostly reads the same number has a MAD
 *     of zero and scatters all the same.
 *
 * Both are asked again without each side's highest and lowest tenth of days,
 * so one wild day cannot make a direction.
 */
import { MeasurementType } from "@/generated/prisma/enums";
import { isCumulativeDaySumType } from "@/lib/measurements/cumulative-day-sum";
import { minimumBandHalfWidth } from "@/lib/measurements/value-domain";
import { mean, medianAbsoluteDeviation } from "@/lib/stats/central";
import { standardDeviation } from "@/lib/stats/spread";

import { CHANGEPOINT_FLOORS } from "./changepoint";

export type LevelChange = "up" | "down" | "same";

/** Makes a MAD a consistent estimate of the standard deviation. */
const MAD_TO_SIGMA = 1.4826;
/** Share of days at each end that one wild day may take up. */
const TRIM_SHARE = 0.1;
/** The change must be this many times its own uncertainty. */
const MIN_STANDARD_ERRORS = 2;
/** Share of the earlier level for a value without a limit of its own. */
const RELATIVE_MIN_CHANGE = 0.05;

/** The limits of `key` (a measurement type or any other series key). */
function limitsOf(
  key: string,
  earlier: number,
): { minDelta: number; spreadFloor: number } {
  const listed = CHANGEPOINT_FLOORS[key as MeasurementType];
  if (listed) return listed;
  const relative =
    !(key in MeasurementType) ||
    key === "SLEEP_DURATION" ||
    isCumulativeDaySumType(key as MeasurementType);
  return {
    minDelta: relative
      ? Math.abs(earlier) * RELATIVE_MIN_CHANGE
      : minimumBandHalfWidth(key),
    spreadFloor: 0,
  };
}

const cutOf = (days: readonly number[]) =>
  Math.max(1, Math.floor(days.length * TRIM_SHARE));

/** The days without the highest and lowest tenth, at least one of each. */
function trimmed(days: readonly number[]): number[] {
  const cut = cutOf(days);
  if (days.length <= cut * 2) return [...days];
  return [...days].sort((a, b) => a - b).slice(cut, -cut);
}

/** The days with each end's tenth moved to the nearest day that stays. */
function drawnIn(days: readonly number[]): number[] {
  const kept = trimmed(days);
  if (kept.length === days.length) return kept;
  const cut = cutOf(days);
  return [
    ...Array<number>(cut).fill(kept[0]),
    ...kept,
    ...Array<number>(cut).fill(kept[kept.length - 1]),
  ];
}

const spreadOf = (days: readonly number[]) =>
  Math.max(
    (medianAbsoluteDeviation(days) ?? 0) * MAD_TO_SIGMA,
    standardDeviation(drawnIn(days), "sample") ?? 0,
  );

/** The smallest change worth naming for `key`, from the level `earlier`. */
export function smallestChange(key: string, earlier: number): number {
  return limitsOf(key, earlier).minDelta;
}

/**
 * `before` and `after` are day values, one per measured day. The caller
 * decides how many days a side needs; an empty side is never a change.
 */
export function levelChange(
  key: string,
  before: readonly number[],
  after: readonly number[],
): LevelChange {
  const from = mean(before);
  const to = mean(after);
  if (from === null || to === null) return "same";
  const { minDelta, spreadFloor } = limitsOf(key, from);
  const spread = Math.max(spreadOf(before), spreadOf(after), spreadFloor);
  const uncertainty = spread * Math.sqrt(1 / before.length + 1 / after.length);
  const bar = Math.max(minDelta, MIN_STANDARD_ERRORS * uncertainty);
  const direction = (delta: number) =>
    // A hair of tolerance, so a difference of exactly the limit counts
    // whatever the last bit of the two means says.
    delta !== 0 && Math.abs(delta) >= bar - 1e-9 ? Math.sign(delta) : 0;
  const plain = direction(to - from);
  const robust = direction(mean(trimmed(after))! - mean(trimmed(before))!);
  if (plain === 0 || plain !== robust) return "same";
  return plain > 0 ? "up" : "down";
}

/** Measured days a side needs before a direction is named. */
export const DIRECTION_MIN_DAYS = 7;

/**
 * The direction shown beside a value on the dashboard, a metric's page and
 * the timeline: {@link levelChange} with at least {@link DIRECTION_MIN_DAYS}
 * measured days on either side, `same` with fewer.
 */
export function levelDirection(
  key: string,
  before: readonly number[],
  after: readonly number[],
): LevelChange {
  return Math.min(before.length, after.length) < DIRECTION_MIN_DAYS
    ? "same"
    : levelChange(key, before, after);
}
