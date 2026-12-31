/**
 * v1.9.0 — period-over-period range deltas for a single metric.
 *
 * Background
 * ----------
 * The Insights metric pages render fixed windows (`avg7`, `avg30`,
 * `slope7/30/90`). A user-selectable time-range with a "vs prior period"
 * delta needs two reads of the same metric: the current window and the
 * previous comparable window, composed into a delta. This is exactly the
 * two-window pattern `computeAvg30LastYearForType` already uses for the
 * year-ago baseline (`summaries-slice.ts`) — current = the trailing window,
 * previous = the equally-sized window immediately before it.
 *
 * Single metric, two reads, no fan-out
 * ------------------------------------
 * The route this backs is single-metric (the metric page is single-metric),
 * so the cost is one DAY-rollup read covering the trailing `2N` days (two
 * years at most), sliced into the current and previous halves. By day, not by
 * the router's coarser buckets: the week or month over the boundary counted
 * whole toward the previous half, days of the current one included. No
 * per-type fan-out, no Prisma-pool burst.
 *
 * Compositional contract
 * ----------------------
 * `count / min / max / mean / sum` are linearly composable across buckets
 * (the rollup tier's compositional contract — `measurement-read-wmy.ts`), so
 * a window aggregate built from DAY buckets equals the per-row aggregate over
 * the same span. SD / slope / r² are intentionally NOT part of
 * the delta — they do not compose, matching the rest of the WMY reader tier.
 *
 * Two kinds of metric are not averaged per reading (`period-values.ts`
 * holds the rule and the reads):
 *   - step-like totals (steps, energy, distance, flights, …) compare the
 *     average DAILY total: a day's readings are pieces of one total, and the
 *     last day and a half still arrives as many small samples before the
 *     drain folds them, so a per-reading mean collapsed the current window;
 *   - sleep compares the average NIGHT (time asleep, reconstructed from the
 *     stage rows): a per-row mean averaged stage segments and in-bed
 *     envelopes, which is no amount of sleep at all.
 * For both, `count` is the number of days or nights.
 */
import type { MeasurementType } from "@/generated/prisma/client";

import {
  windowWeighting,
  type WindowWeighting,
} from "@/lib/measurements/day-statistic";
import {
  aggregatePerPeriod,
  dailyTotalsEndKey,
  periodKindOf,
  readDailyTotals,
  readNightlySleep,
} from "@/lib/analytics/period-values";
import {
  aggregateWmyBuckets,
  type RollupBucketRow,
} from "@/lib/rollups/measurement-read-wmy";
import { readCanonicalRollupBuckets } from "@/lib/rollups/measurement-read";
import { levelDirection } from "@/lib/insights/derived/level-change";
import { shiftDateKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  ANALYTICS_RANGES,
  rangeWindowDays,
  type AnalyticsRange,
  type RangeDeltaResult,
  type RangeTrend,
  type WindowAggregate,
} from "@/lib/analytics/range-shared";

// The range constants + result shapes live in the client-safe
// `range-shared` module so the insights client bundle never pulls the
// server-only rollup readers (and `pg`) through a range import. Re-exported
// here so existing server-side callers keep importing from `range-delta`.
export {
  ANALYTICS_RANGES,
  rangeWindowDays,
  type AnalyticsRange,
  type RangeDeltaResult,
  type WindowAggregate,
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** The two windows, and the day values each was composed from. */
export interface WindowHalves {
  current: WindowAggregate;
  previous: WindowAggregate;
  days: { current: number[]; previous: number[] };
}

/**
 * The one direction the dashboard tile and the metric page show for a
 * period-over-period comparison (#176), by the rule the timeline uses too
 * (`levelDirection`): a change counts only when it is larger than what this
 * value does from day to day anyway, with at least seven measured days in
 * either window. A smaller one, or too few days, reads as flat, and so does
 * one the printed `delta` contradicts (it weighs readings, the rule days).
 */
export function rangeTrend(
  type: MeasurementType,
  delta: number | null,
  days: WindowHalves["days"],
): RangeTrend {
  if (delta === null) return "unknown";
  const direction = levelDirection(type, days.previous, days.current);
  if (direction === "up" && delta > 0) return "up";
  if (direction === "down" && delta < 0) return "down";
  return "flat";
}

/**
 * Slice the resolved buckets into the current half (`[now-N, now)`) and the
 * previous half (`[now-2N, now-N)`) and compose each. Pure over the bucket
 * rows + the window boundaries so the composition is unit-testable without a
 * DB. `bucketStart` is the slice key — the same conservative overlap filter
 * `computeAvg30LastYearForType` uses (a bucket counts toward the half its
 * `bucketStart` falls into).
 */
export function sliceWindowDelta(
  rows: RollupBucketRow[],
  windowDays: number,
  now: number,
  weighting: WindowWeighting = "count",
): WindowHalves {
  const currentStart = now - windowDays * DAY_MS;
  const previousStart = now - 2 * windowDays * DAY_MS;
  const currentRows: RollupBucketRow[] = [];
  const previousRows: RollupBucketRow[] = [];
  for (const row of rows) {
    const t = row.bucketStart.getTime();
    if (t >= currentStart && t < now) {
      currentRows.push(row);
    } else if (t >= previousStart && t < currentStart) {
      previousRows.push(row);
    }
  }
  return {
    current: aggregateWmyBuckets(currentRows, weighting),
    previous: aggregateWmyBuckets(previousRows, weighting),
    days: {
      current: currentRows.map((row) => row.mean),
      previous: previousRows.map((row) => row.mean),
    },
  };
}

/** Split `(at, value)` points into the current and previous halves. */
function splitPerPeriod(
  points: ReadonlyArray<{ at: Date; value: number }>,
  windowDays: number,
  now: number,
): WindowHalves {
  const currentStart = now - windowDays * DAY_MS;
  const previousStart = now - 2 * windowDays * DAY_MS;
  const current: number[] = [];
  const previous: number[] = [];
  for (const p of points) {
    const t = p.at.getTime();
    if (t >= currentStart && t < now) current.push(p.value);
    else if (t >= previousStart && t < currentStart) previous.push(p.value);
  }
  return {
    current: aggregatePerPeriod(current),
    previous: aggregatePerPeriod(previous),
    days: { current, previous },
  };
}

/**
 * Split one-per-day totals into the `windowDays` completed days ending
 * `endKey` (current) and the `windowDays` days before them (previous).
 */
export function splitDailyTotals(
  points: ReadonlyArray<{ day: string; value: number }>,
  windowDays: number,
  endKey: string,
): WindowHalves {
  const currentStart = shiftDateKey(endKey, -(windowDays - 1));
  const previousStart = shiftDateKey(endKey, -(2 * windowDays - 1));
  const current: number[] = [];
  const previous: number[] = [];
  for (const p of points) {
    if (p.day > endKey) continue;
    if (p.day >= currentStart) current.push(p.value);
    else if (p.day >= previousStart) previous.push(p.value);
  }
  return {
    current: aggregatePerPeriod(current),
    previous: aggregatePerPeriod(previous),
    days: { current, previous },
  };
}

/**
 * Compose the period-over-period delta from the two window aggregates.
 * Pure — pinned by unit test. Guards both the missing-data case (either
 * window empty → delta null) and the divide-by-zero case (prior mean zero or
 * null → deltaPct null) so the caption never paints a misleading 0 %.
 */
export function composeDelta(
  current: WindowAggregate,
  previous: WindowAggregate,
): { delta: number | null; deltaPct: number | null } {
  if (current.mean === null || previous.mean === null) {
    return { delta: null, deltaPct: null };
  }
  const delta = current.mean - previous.mean;
  const deltaPct = previous.mean !== 0 ? delta / previous.mean : null;
  return { delta, deltaPct };
}

/**
 * Read the current vs previous window for one `(userId, type)` and compose
 * the delta. Reads a single `2N`-day window of DAY buckets, so each day counts
 * toward the half it lies in. Returns a zeroed result on a coverage miss — the route
 * still answers 200 with empty windows so the UI shows "no prior-period
 * data" rather than erroring.
 */
export async function computeRangeDelta(
  userId: string,
  type: MeasurementType,
  range: AnalyticsRange,
  now: number = Date.now(),
  /**
   * Reads a caller already holds (the dashboard summary loads both), so a
   * card-per-metric caller pays one read per metric and not three.
   */
  known: { timezone?: string; priorityJson?: unknown } = {},
): Promise<RangeDeltaResult> {
  const windowDays = rangeWindowDays(range);

  const kind = periodKindOf(type);
  if (kind === "night") {
    const points = await readNightlySleep(
      userId,
      now - 2 * windowDays * DAY_MS,
      now,
      known,
    );
    const { current, previous, days } = splitPerPeriod(points, windowDays, now);
    const { delta, deltaPct } = composeDelta(current, previous);
    return {
      range,
      windowDays,
      granularity: points.length === 0 ? "none" : "live",
      current,
      previous,
      delta,
      deltaPct,
      trend: rangeTrend(type, delta, days),
    };
  }

  if (kind === "day") {
    const timezone = known.timezone ?? (await resolveUserTimezone(userId));
    const endKey = dailyTotalsEndKey(now, timezone);
    const points = await readDailyTotals(
      userId,
      type,
      shiftDateKey(endKey, -(2 * windowDays - 1)),
      endKey,
      { ...known, timezone, now },
    );
    const { current, previous, days } = splitDailyTotals(
      points,
      windowDays,
      endKey,
    );
    const { delta, deltaPct } = composeDelta(current, previous);
    return {
      range,
      windowDays,
      granularity: points.length === 0 ? "none" : "DAY",
      current,
      previous,
      delta,
      deltaPct,
      trend: rangeTrend(type, delta, days),
    };
  }

  const days = await readCanonicalRollupBuckets({
    userId,
    type,
    granularity: "DAY",
    from: new Date(now - 2 * windowDays * DAY_MS),
    to: null,
    userPriorityJson: known.priorityJson,
  });
  if (days.length === 0) {
    const empty: WindowAggregate = {
      count: 0,
      min: null,
      max: null,
      mean: null,
      sum: null,
    };
    return {
      range,
      windowDays,
      granularity: "none",
      current: empty,
      previous: empty,
      delta: null,
      deltaPct: null,
      trend: "unknown",
    };
  }
  const halves = sliceWindowDelta(days, windowDays, now, windowWeighting(type));
  const { current, previous } = halves;
  const { delta, deltaPct } = composeDelta(current, previous);
  return {
    range,
    windowDays,
    granularity: "DAY",
    current,
    previous,
    delta,
    deltaPct,
    trend: rangeTrend(type, delta, halves.days),
  };
}
