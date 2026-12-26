/**
 * One value per night or per day, for the two kinds of metric a mean over
 * stored rows misdescribes.
 *
 *   - Sleep is stored one row per stage, plus in-bed envelopes. A mean over
 *     those rows averages stage segments, which is no amount of sleep at all;
 *     a night is read by reconstructing it (`reconstructSleepNights`), and
 *     its value is the time asleep.
 *   - A daily total (`DAY_TOTAL_TYPES`: steps, energy, distance, flights,
 *     daylight, screen time, …) arrives as pieces of the total or as one row
 *     rewritten through the day, so its value is the day's total, and only a
 *     day that has ended counts: a day still running is part of a total, and
 *     against whole days it reads low every morning.
 *
 * Every other metric is a reading, and its rollup buckets already describe it.
 * `periodKindOf` names which rule applies, `readPeriodValues` reads it over a
 * span, and `readWindowSeries` (a trailing window) and `readDayRange` (stated
 * calendar days) read any metric by the rule that fits it, so a reader that
 * summarises a window never averages rollup buckets for sleep or a running
 * total.
 */
import type {
  MeasurementType,
  RollupGranularity,
} from "@/generated/prisma/client";

import { prisma } from "@/lib/db";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { DEVICE_EXERCISE_MINUTE_TYPES } from "@/lib/analytics/score/device-exercise-minutes";
import { reconstructSleepNights } from "@/lib/analytics/sleep-night";
import { readCanonicalCumulativeDayTotals } from "@/lib/measurements/cumulative-day-totals";
import { windowWeighting } from "@/lib/measurements/day-statistic";
import {
  aggregateWmyBuckets,
  pickRollupGranularityForWindow,
  readBestGranularityRollups,
} from "@/lib/rollups/measurement-read-wmy";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { readCanonicalDays } from "@/lib/rollups/measurement-rollup-reads";
import { SCREEN_TIME_FIGURES } from "@/lib/screen-time/day-rule";
import { SLEEP_STAGE_ROW_SELECT } from "@/lib/sleep/stage-row-select";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { loadUserWeekStart } from "@/lib/user-format-preferences";
import { type IsoWeekday, weekStartOfDateKey } from "@/lib/week-start";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import type { WindowAggregate } from "@/lib/analytics/range-shared";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** `night` for sleep, `day` for a daily total, `null` for a reading. */
export type PeriodKind = "night" | "day";

/**
 * Every type stored as a total of the day so far: the ones summed from
 * samples, and the figures a source sends as one row a day and rewrites while
 * the day runs (screen time, a device's intensity minutes).
 */
const DAY_TOTAL_TYPES: ReadonlySet<string> = new Set<MeasurementType>([
  ...CUMULATIVE_HK_TYPES,
  ...SCREEN_TIME_FIGURES,
  ...DEVICE_EXERCISE_MINUTE_TYPES,
]);

export function periodKindOf(type: string): PeriodKind | null {
  if (type === "SLEEP_DURATION") return "night";
  if (DAY_TOTAL_TYPES.has(type)) return "day";
  return null;
}

/** One night's time asleep or one day's total. */
export interface PeriodPoint {
  /** The wake day of a night, the calendar day of a daily total. */
  day: string;
  /** The night's latest instant, or the day as a UTC-midnight label. */
  at: Date;
  value: number;
}

/** Reads a caller already holds, so it does not pay for them again. */
export interface PeriodReadKnown {
  timezone?: string;
  priorityJson?: unknown;
  /** The read's instant (ms), for which days are still running; now if absent. */
  now?: number;
}

/**
 * Aggregate one value per day or night (a daily total, a night's time
 * asleep): `count` is the number of days or nights, `mean` their average.
 */
export function aggregatePerPeriod(values: readonly number[]): WindowAggregate {
  if (values.length === 0) {
    return { count: 0, min: null, max: null, mean: null, sum: null };
  }
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { count: values.length, min, max, mean: sum / values.length, sum };
}

/**
 * The last day a daily total may count for: yesterday on the user's calendar.
 * Counting today's still-growing total made every delta read "down" in the
 * morning.
 */
export function dailyTotalsEndKey(now: number, timezone: string): string {
  return shiftDateKey(userDayKey(new Date(now), timezone), -1);
}

/**
 * The daily totals of a step-like metric over the user's local days `fromKey`
 * to `toKey` (both included), one point per day with a reading: the totals the
 * per-day chart shows (`readCanonicalCumulativeDayTotals`). They are not read
 * from the DAY rollups, whose buckets are UTC days: a total stamped at local
 * midnight, as the iPhone stamps every one, lies in the previous UTC day east
 * of UTC, so today's running total stood there as yesterday's. A day that has
 * ended in the profile's zone but still runs where its readings were taken
 * does not count yet either.
 */
export async function readDailyTotals(
  userId: string,
  type: MeasurementType,
  fromKey: string,
  toKey: string,
  known: PeriodReadKnown = {},
): Promise<PeriodPoint[]> {
  if (toKey < fromKey) return [];
  const { timeZone, priorityJson } = await periodFrame(userId, known);
  const totals = await readCanonicalCumulativeDayTotals({
    userId,
    type,
    timeZone,
    fromDateKey: fromKey,
    toDateKey: toKey,
    priorityJson,
    ...(known.now !== undefined && { now: new Date(known.now) }),
  });
  return totals
    .filter((t) => !t.running)
    .map((t) => ({
      day: t.dateKey,
      at: dayKeyAsUtcMidnight(t.dateKey),
      value: t.total,
    }));
}

/** The user's zone and source order, read unless the caller holds them. */
async function periodFrame(
  userId: string,
  known: PeriodReadKnown,
): Promise<{ timeZone: string; priorityJson: unknown }> {
  const [timeZone, priorityJson] = await Promise.all([
    known.timezone ?? resolveUserTimezone(userId),
    known.priorityJson !== undefined
      ? known.priorityJson
      : loadUserSourcePriority(userId),
  ]);
  return { timeZone, priorityJson };
}

/**
 * Time asleep per reconstructed night whose latest instant lies in
 * `[fromMs, toMs)`, one point per night with sleep in it. A night is read
 * whole on both sides of the span before it is kept or dropped, so a span
 * that ends mid-night never counts the hours before `toMs` as a short night.
 */
export async function readNightlySleep(
  userId: string,
  fromMs: number,
  toMs: number,
  known: PeriodReadKnown = {},
): Promise<PeriodPoint[]> {
  // A night's rows start the evening before its wake day and may run past
  // `toMs`: read one day more on each side, keep whole nights below.
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      type: "SLEEP_DURATION",
      deletedAt: null,
      measuredAt: {
        gte: new Date(fromMs - DAY_MS),
        lt: new Date(toMs + DAY_MS),
      },
    },
    orderBy: { measuredAt: "asc" },
    select: SLEEP_STAGE_ROW_SELECT,
  });
  if (rows.length === 0) return [];
  const { timeZone, priorityJson } = await periodFrame(userId, known);
  return reconstructSleepNights(rows, timeZone, priorityJson)
    .filter(
      (n) =>
        n.asleepMinutes > 0 &&
        n.measuredAt.getTime() >= fromMs &&
        n.measuredAt.getTime() < toMs,
    )
    .map((n) => ({ day: n.night, at: n.measuredAt, value: n.asleepMinutes }));
}

/**
 * The day a span's bound names. UTC midnight is a bare date, and so is the
 * last minute of a UTC day at the span's end: that is how an inclusive end is
 * written (`T23:59:59Z`), and read by its local day it named the next one
 * east of UTC. Every other bound names the local day it falls on.
 */
function spanDayKey(ms: number, timezone: string, end = false): string {
  const intoUtcDay = ms % DAY_MS;
  const stated = intoUtcDay === 0 || (end && intoUtcDay >= DAY_MS - MINUTE_MS);
  return stated
    ? dateOnlyKey(new Date(ms))
    : userDayKey(new Date(ms), timezone);
}

/**
 * The nights or completed days of `type` in `[fromMs, toMs)`, oldest first;
 * `null` for a metric whose rollup buckets already describe it. Daily totals
 * end at `dailyTotalsEndKey(now)`, so a day still running never counts. A
 * daily total cannot be split, so a span starting inside a local day includes
 * that day; `spanDayKey` says which day a bound names. A span ending at `now`
 * counts back in calendar days, so a clock change inside it neither adds nor
 * drops one.
 */
export async function readPeriodValues(
  userId: string,
  type: MeasurementType,
  fromMs: number,
  toMs: number,
  opts: PeriodReadKnown = {},
): Promise<{ kind: PeriodKind; points: PeriodPoint[] } | null> {
  const kind = periodKindOf(type);
  if (kind === null) return null;
  if (kind === "night") {
    return { kind, points: await readNightlySleep(userId, fromMs, toMs, opts) };
  }
  const timezone = opts.timezone ?? (await resolveUserTimezone(userId));
  const now = opts.now ?? Date.now();
  const endKey = dailyTotalsEndKey(now, timezone);
  // An end in the future is yesterday, however far off it is stated.
  const lastKey = toMs >= now ? endKey : spanDayKey(toMs - 1, timezone, true);
  const fromKey =
    toMs === now
      ? shiftDateKey(endKey, 1 - Math.round((toMs - fromMs) / DAY_MS))
      : spanDayKey(fromMs, timezone);
  return {
    kind,
    points: await readDailyTotals(
      userId,
      type,
      fromKey,
      lastKey < endKey ? lastKey : endKey,
      { ...opts, timezone },
    ),
  };
}

/**
 * The longest span sleep is read over night by night. Nights are rebuilt
 * from every stage row in memory, so a span reaching back years would load
 * them all; a longer span keeps its latest year (the reach of the longest
 * trailing window).
 */
export const NIGHT_SPAN_MAX_DAYS = 365;

/** A window's values: nights, completed days, or rollup bucket means. */
export interface WindowSeries {
  /** `night`, `DAY` for daily totals, or the rollup granularity. */
  granularity: string;
  /** The span's start as read: later than asked when sleep was capped. */
  fromMs: number;
  /** `day` is the bucket's first day, or the wake day of a night. */
  points: Array<{ day: string; at: Date; value: number }>;
  /** Count / mean / min / max over the window, by the same rule. */
  aggregate: WindowAggregate;
}

/**
 * Any metric over the trailing window `[askedFromMs, now)`: sleep by night
 * and a step-like total by completed day (`readPeriodValues`), every other
 * metric from the rollup buckets at the coarsest granularity that resolves
 * the window. `null` when the rollup tier has nothing. Sleep is read over at
 * most `NIGHT_SPAN_MAX_DAYS`, ending at `now`. A stated range is
 * {@link readDayRange}: this router picks its granularity by the distance to
 * today, which says nothing about a range that ended in the past.
 */
export async function readWindowSeries(
  userId: string,
  type: MeasurementType,
  askedFromMs: number,
  now: number = Date.now(),
): Promise<WindowSeries | null> {
  const fromMs =
    periodKindOf(type) === "night"
      ? Math.max(askedFromMs, now - NIGHT_SPAN_MAX_DAYS * DAY_MS)
      : askedFromMs;
  const periods = await readPeriodValues(userId, type, fromMs, now, { now });
  if (periods) {
    return {
      granularity: periods.kind === "night" ? "night" : "DAY",
      fromMs,
      points: periods.points,
      aggregate: aggregatePerPeriod(periods.points.map((p) => p.value)),
    };
  }
  const reachDays = Math.ceil((now - fromMs) / DAY_MS);
  if (!Number.isFinite(reachDays) || reachDays <= 0) return null;
  const read = await readBestGranularityRollups(userId, type, reachDays);
  if (!read) return null;
  return {
    granularity: read.granularity,
    fromMs,
    points: read.rows.map((r) => ({
      day: dateOnlyKey(r.bucketStart),
      at: r.bucketStart,
      value: r.mean,
    })),
    aggregate: aggregateWmyBuckets(read.rows, windowWeighting(type)),
  };
}

/**
 * The bucket a day of a long range is folded into for its points: the first
 * day of its week, from the account's week start, or the month.
 */
function foldKeyOf(
  dayKey: string,
  granularity: RollupGranularity,
  weekStart: IsoWeekday,
): string {
  if (granularity === "WEEK") return weekStartOfDateKey(dayKey, weekStart);
  return granularity === "MONTH" ? dayKey.slice(0, 7) : dayKey;
}

/**
 * Any metric over the calendar days `fromKey` to `toKey`, both included and
 * nothing outside them, however long ago they were. The figures come from the
 * days themselves: a week, month or year bucket holds days the range does not
 * name, and one that starts before the range was left out whole.
 *
 * Sleep counts the nights that woke on one of the days (at most the last
 * `NIGHT_SPAN_MAX_DAYS` of them), a step-like total the completed local days,
 * any other metric its UTC days, the cut of the DAY rollups
 * (`readCanonicalDays`). Only the POINTS of a range longer than a year are folded into
 * weeks or months (`pickRollupGranularityForWindow`), each from its days
 * inside the range and dated by the first of them.
 */
export async function readDayRange(
  userId: string,
  type: MeasurementType,
  fromKey: string,
  toKey: string,
  now: number = Date.now(),
): Promise<WindowSeries | null> {
  const kind = periodKindOf(type);
  const earliest = shiftDateKey(toKey, -(NIGHT_SPAN_MAX_DAYS - 1));
  const startKey = kind === "night" && fromKey < earliest ? earliest : fromKey;
  const from = dayKeyAsUtcMidnight(startKey);
  const to = dayKeyAsUtcMidnight(shiftDateKey(toKey, 1));
  if (kind !== null) {
    // A night belongs to its wake day in the person's zone, which can lie a
    // day off the UTC edges.
    const points =
      kind === "night"
        ? (
            await readNightlySleep(
              userId,
              from.getTime() - DAY_MS,
              to.getTime() + DAY_MS,
            )
          ).filter((n) => n.day >= startKey && n.day <= toKey)
        : ((
            await readPeriodValues(userId, type, from.getTime(), to.getTime(), {
              now,
            })
          )?.points ?? []);
    return {
      granularity: kind === "night" ? "night" : "DAY",
      fromMs: from.getTime(),
      points,
      aggregate: aggregatePerPeriod(points.map((p) => p.value)),
    };
  }
  const days = await readCanonicalDays({ userId, type, from, to, now });
  if (days.length === 0) return null;
  const weighting = windowWeighting(type);
  const granularity = pickRollupGranularityForWindow(
    Math.round((to.getTime() - from.getTime()) / DAY_MS),
  );
  const weekStart = await loadUserWeekStart(userId);
  const buckets = new Map<string, typeof days>();
  for (const day of days) {
    const key = foldKeyOf(dateOnlyKey(day.bucketStart), granularity, weekStart);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(day);
    else buckets.set(key, [day]);
  }
  return {
    granularity,
    fromMs: from.getTime(),
    points: [...buckets.values()].flatMap((bucket) => {
      const at = bucket[0].bucketStart;
      const value = aggregateWmyBuckets(bucket, weighting).mean;
      return value === null ? [] : [{ day: dateOnlyKey(at), at, value }];
    }),
    aggregate: aggregateWmyBuckets(days, weighting),
  };
}
