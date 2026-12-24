/**
 * One value per night or per day, for the two kinds of metric a mean over
 * stored rows misdescribes.
 *
 *   - Sleep is stored one row per stage, plus in-bed envelopes. A mean over
 *     those rows averages stage segments, which is no amount of sleep at all;
 *     a night is read by reconstructing it (`reconstructSleepNights`), and
 *     its value is the time asleep.
 *   - A step-like total (`CUMULATIVE_HK_TYPES`: steps, energy, distance,
 *     flights, daylight, …) arrives as pieces of one daily total, so its
 *     value is the day's total, and only a day that has ended counts: a day
 *     still running is part of a total, and against whole days it reads low
 *     every morning.
 *
 * Every other metric is a reading, and its rollup buckets already describe it.
 * `periodKindOf` names which rule applies, `readPeriodValues` reads it over a
 * span, and `readWindowSeries` / `readWindowAggregate` read any metric over a
 * span by the rule that fits it, so a reader that summarises a window never
 * averages rollup buckets for sleep or a running total.
 */
import type { MeasurementType } from "@/generated/prisma/client";

import { prisma } from "@/lib/db";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { reconstructSleepNights } from "@/lib/analytics/sleep-night";
import { readRollupBuckets } from "@/lib/rollups/measurement-rollup-reads";
import { windowWeighting } from "@/lib/measurements/day-statistic";
import {
  aggregateWmyBuckets,
  readBestGranularityRollups,
} from "@/lib/rollups/measurement-read-wmy";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { SLEEP_STAGE_ROW_SELECT } from "@/lib/sleep/stage-row-select";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { dayKeyAsUtcMidnight, dateOnlyKey } from "@/lib/tz/date-only";
import type { WindowAggregate } from "@/lib/analytics/range-shared";

const DAY_MS = 24 * 60 * 60 * 1000;

/** `night` for sleep, `day` for a daily total, `null` for a reading. */
export type PeriodKind = "night" | "day";

export function periodKindOf(type: string): PeriodKind | null {
  if (type === "SLEEP_DURATION") return "night";
  if (CUMULATIVE_HK_TYPES.has(type as MeasurementType)) return "day";
  return null;
}

/** One night's time asleep or one day's total. */
export interface PeriodPoint {
  /** The wake day of a night, the calendar day of a daily total. */
  day: string;
  /** The night's latest instant, or the day's start. */
  at: Date;
  value: number;
}

/** Reads a caller already holds, so it does not pay for them again. */
export interface PeriodReadKnown {
  timezone?: string;
  priorityJson?: unknown;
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
 * The last day a daily total may count for: yesterday on the user's
 * calendar, and never a UTC day bucket that has not ended yet. The DAY
 * rollups are UTC buckets; east of UTC the bucket keyed "yesterday" is still
 * filling until UTC midnight, so the earlier of the two keys wins. Counting
 * today's still-growing total made every delta read "down" in the morning.
 */
export function dailyTotalsEndKey(now: number, timezone: string): string {
  const localYesterday = shiftDateKey(userDayKey(new Date(now), timezone), -1);
  const utcYesterday = shiftDateKey(
    // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the DAY rollups are UTC buckets, so the earlier of the local and the UTC yesterday wins (see the doc comment)
    new Date(now).toISOString().slice(0, 10),
    -1,
  );
  return localYesterday < utcYesterday ? localYesterday : utcYesterday;
}

/**
 * The canonical daily totals of a step-like metric over the days `fromKey`
 * to `toKey` (both included), one point per day with a reading.
 */
export async function readDailyTotals(
  userId: string,
  type: MeasurementType,
  fromKey: string,
  toKey: string,
): Promise<PeriodPoint[]> {
  if (toKey < fromKey) return [];
  const rows = await readRollupBuckets(
    userId,
    type,
    "DAY",
    dayKeyAsUtcMidnight(fromKey),
    dayKeyAsUtcMidnight(shiftDateKey(toKey, 1)),
  );
  return rows.map((r) => ({
    day: dateOnlyKey(r.bucketStart),
    at: r.bucketStart,
    value: r.mean * r.count,
  }));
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
  const [tz, priorityJson] = await Promise.all([
    known.timezone ?? resolveUserTimezone(userId),
    known.priorityJson !== undefined
      ? known.priorityJson
      : loadUserSourcePriority(userId),
  ]);
  return reconstructSleepNights(rows, tz, priorityJson)
    .filter(
      (n) =>
        n.asleepMinutes > 0 &&
        n.measuredAt.getTime() >= fromMs &&
        n.measuredAt.getTime() < toMs,
    )
    .map((n) => ({ day: n.night, at: n.measuredAt, value: n.asleepMinutes }));
}

/**
 * The nights or completed days of `type` in `[fromMs, toMs)`, oldest first;
 * `null` for a metric whose rollup buckets already describe it. Daily totals
 * end at `dailyTotalsEndKey(now)`, so a day still running never counts. A
 * daily total cannot be split, so a span starting inside a UTC day bucket
 * includes that day.
 */
export async function readPeriodValues(
  userId: string,
  type: MeasurementType,
  fromMs: number,
  toMs: number,
  opts: PeriodReadKnown & { now?: number } = {},
): Promise<{ kind: PeriodKind; points: PeriodPoint[] } | null> {
  const kind = periodKindOf(type);
  if (kind === null) return null;
  if (kind === "night") {
    return { kind, points: await readNightlySleep(userId, fromMs, toMs, opts) };
  }
  const now = opts.now ?? Date.now();
  const endKey = dailyTotalsEndKey(
    now,
    opts.timezone ?? (await resolveUserTimezone(userId)),
  );
  const lastKey = dateOnlyKey(new Date(toMs - 1));
  return {
    kind,
    points: await readDailyTotals(
      userId,
      type,
      dateOnlyKey(new Date(fromMs)),
      lastKey < endKey ? lastKey : endKey,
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
  points: Array<{ at: Date; value: number }>;
  /** Count / mean / min / max over the window, by the same rule. */
  aggregate: WindowAggregate;
}

/**
 * Any metric over `[fromMs, toMs)`: sleep by night and a step-like total by
 * completed day (`readPeriodValues`), every other metric from the rollup
 * buckets that start inside the span, at the coarsest granularity that
 * reaches back to `fromMs`; `trailing` marks `[fromMs, now)` as the router's
 * own trailing window. `null` when the rollup tier has nothing. Sleep is
 * read over at most `NIGHT_SPAN_MAX_DAYS`, ending at `toMs`.
 */
export async function readWindowSeries(
  userId: string,
  type: MeasurementType,
  askedFromMs: number,
  toMs: number,
  opts: { now?: number; trailing?: boolean } = {},
): Promise<WindowSeries | null> {
  const now = opts.now ?? Date.now();
  const fromMs =
    periodKindOf(type) === "night"
      ? Math.max(askedFromMs, toMs - NIGHT_SPAN_MAX_DAYS * DAY_MS)
      : askedFromMs;
  const periods = await readPeriodValues(userId, type, fromMs, toMs, { now });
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
  // A trailing window is the router's own; a span reaches back to `fromMs`
  // and keeps the buckets that start inside it.
  const rows = opts.trailing
    ? read.rows
    : read.rows.filter((r) => {
        const t = r.bucketStart.getTime();
        return t >= fromMs && t < toMs;
      });
  return {
    granularity: read.granularity,
    fromMs,
    points: rows.map((r) => ({ at: r.bucketStart, value: r.mean })),
    aggregate: aggregateWmyBuckets(rows, windowWeighting(type)),
  };
}
