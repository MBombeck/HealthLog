/**
 * The one definition of a measurement type's value on a local day.
 *
 * Sleep is the night's time asleep (`nightSleepMinutes`, keyed by wake day),
 * a cumulative type (steps, energy, distance, flights, daylight, falls) is
 * the canonical source's day total, a pulse day is the mean of its local
 * hours' means, and everything else is the mean of the day's readings.
 * Correlations, the mood and cycle crosstabs, the Coach snapshot and the
 * doctor report all read their day values here, so one metric gives one
 * number for one day on every surface (`day-series-guard.test.ts`). A
 * reading's day is its own zone's when it carries one (`reading-zone.ts`),
 * the day the day view files it under.
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import type { DailySeriesPoint } from "@/lib/insights/correlation-discovery";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import {
  keepOneExternalWriterPerHour,
  metricKeyForType,
} from "@/lib/measurements/cumulative-day-sum";
import { pickCanonicalSourceRows } from "@/lib/analytics/source-priority";
import {
  reconstructSleepSessions,
  nightSleepMinutes,
  pickMainNightAndNaps,
  type SleepStageRow,
} from "@/lib/analytics/sleep-night";
import { dayValue, type DayReading } from "@/lib/measurements/day-mean";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import { userDayKey } from "@/lib/tz/format";
import { readingDayKey, readingDayKeyIn } from "@/lib/tz/reading-zone";

/**
 * Collapse rows to per-day MEANS keyed in the user's tz. This is
 * the correct grain for spot metrics (BP, glucose, HRV, resting HR, weight,
 * mood) where a day's reduction is the average of its readings. Cumulative
 * metrics and sleep must NOT use this — see `buildMeasurementDailySeries`.
 *
 * Hoisted here from the two former call sites (`/api/insights/correlations`
 * and `metric-correlation-context.ts`) so both surfaces stay byte-identical
 * instead of drifting as two independently-maintained copies — the same
 * class of drift that let the cumulative/sleep grain bug below slip into
 * one file and not the other.
 */
export function toDailyMeans(
  rows: Array<{ value: number; at: Date; timeZone?: string | null }>,
  tz: string,
): DailySeriesPoint[] {
  const byDay = new Map<string, { sum: number; count: number }>();
  for (const r of rows) {
    if (!Number.isFinite(r.value)) continue;
    const day = readingDayKey(r.at, r.timeZone, tz);
    const acc = byDay.get(day) ?? { sum: 0, count: 0 };
    acc.sum += r.value;
    acc.count += 1;
    byDay.set(day, acc);
  }
  return [...byDay.entries()]
    .map(([day, acc]) => ({ day, value: acc.sum / acc.count }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** Minimum row shape `buildMeasurementDailySeries` needs per raw reading. */
export interface MeasurementSeriesRow {
  value: number;
  at: Date;
  source: MeasurementSource;
  deviceType: string | null;
  ingestTokenId: string | null;
  /** Only populated (and only consulted) for SLEEP_DURATION rows. */
  sleepStage: SleepStageRow["sleepStage"] | null;
  /** The sleep session mark, and a day total's `stats:` id (#1940). */
  externalId: string | null;
  /**
   * The reading's own zone; null reads it in the profile zone. Required, so a
   * reader that drops the column fails to compile instead of moving the day.
   */
  timeZone: string | null;
}

/**
 * Collapse one MeasurementType's raw rows to a single-grain daily
 * series, keyed in the user's tz. Fixes a correlation-discovery distortion:
 * `ACTIVITY_STEPS` and other cumulative HK types were being reduced with
 * `toDailyMeans`, which blends per-sample chunk averages (~350 steps, from
 * the not-yet-nightly-drained window) with drained `stats:` daily totals
 * (~8400 steps) into one meaningless per-day figure. `SLEEP_DURATION` was
 * averaging per-STAGE segment durations (~45 min) instead of summing a
 * night's total time asleep, and without collapsing overlapping sources
 * first (a WHOOP + Apple Health night double-counted).
 *
 *  - `SLEEP_DURATION` → per-night TOTAL time asleep for the MAIN session
 *    (naps excluded, matching the dashboard/list convention), via
 *    `reconstructSleepSessions` — the same writer-dedup + per-night
 *    collapse the sleep list route and dashboard tile use.
 *  - `CUMULATIVE_HK_TYPES` (steps, active energy, distance, flights,
 *    daylight, falls) → source-collapsed per-day SUM, via
 *    `pickCanonicalSourceRows` (a type with no ladder passes every row
 *    through unchanged, matching the picker's documented fallback).
 *  - everything else → per-day MEAN via `toDailyMeans` (unchanged).
 */
export function buildMeasurementDailySeries(
  type: MeasurementType,
  rows: MeasurementSeriesRow[],
  tz: string,
  priorityJson: unknown,
): DailySeriesPoint[] {
  if (type === "SLEEP_DURATION") {
    return buildSleepDailySeries(rows, tz, priorityJson);
  }
  if (CUMULATIVE_HK_TYPES.has(type)) {
    return buildCumulativeDailySeries(type, rows, tz, priorityJson);
  }
  // A day of pulse is the weighted mean of its local hours' means, any other
  // type the mean of its readings (`day-mean.ts`).
  const byDay = new Map<string, DayReading[]>();
  for (const r of rows) {
    if (!Number.isFinite(r.value)) continue;
    const day = readingDayKey(r.at, r.timeZone, tz);
    const list = byDay.get(day) ?? [];
    list.push({ value: r.value, measuredAt: r.at });
    byDay.set(day, list);
  }
  return [...byDay.entries()]
    .map(([day, list]) => ({ day, value: dayValue(type, list, tz) as number }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
}

function buildSleepDailySeries(
  rows: MeasurementSeriesRow[],
  tz: string,
  priorityJson: unknown,
): DailySeriesPoint[] {
  const stageRows: SleepStageRow[] = rows.map(({ at, ...r }) => ({
    ...r,
    measuredAt: at,
  }));
  const sessions = reconstructSleepSessions(stageRows, tz, priorityJson);

  const byNight = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const list = byNight.get(s.night) ?? [];
    list.push(s);
    byNight.set(s.night, list);
  }

  // A day's sleep point is the night (`nightSleepMinutes`), as the series
  // route and the sleep score read it; a nap is not added to it.
  const points: DailySeriesPoint[] = [];
  for (const [night, nightSessions] of byNight) {
    const day = pickMainNightAndNaps(nightSessions);
    if (!day.main && day.naps.length === 0) continue;
    points.push({ day: night, value: nightSleepMinutes(day) });
  }
  return points.sort((a, b) => (a.day < b.day ? -1 : 1));
}

function buildCumulativeDailySeries(
  type: MeasurementType,
  rows: MeasurementSeriesRow[],
  tz: string,
  priorityJson: unknown,
): DailySeriesPoint[] {
  const metricKey = metricKeyForType(type);
  const picked = rows.map((r) => ({ ...r, measuredAt: r.at, type }));
  const dayOf = readingDayKeyIn(tz);
  // No ladder: every source counts, one EXTERNAL token an hour (#1940).
  const canonicalRows = metricKey
    ? pickCanonicalSourceRows(picked, metricKey, priorityJson, dayOf)
        .canonicalRows
    : keepOneExternalWriterPerHour(picked, dayOf);

  const byDay = new Map<string, number>();
  for (const row of canonicalRows) {
    if (!Number.isFinite(row.value)) continue;
    const key = dayOf(row.measuredAt, row);
    byDay.set(key, (byDay.get(key) ?? 0) + row.value);
  }
  return [...byDay.entries()]
    .map(([day, value]) => ({ day, value }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** A raw reading with the writer columns the canonical pick needs. */
export interface DayValueSourceRow {
  value: number;
  measuredAt: Date;
  source: MeasurementSource;
  deviceType: string | null;
  ingestTokenId: string | null;
  externalId: string | null;
  sleepStage?: SleepStageRow["sleepStage"] | null;
  /** The reading's own zone; null reads it in the profile zone. */
  timeZone: string | null;
}

/**
 * One type's readings as one row per local day, the day's value by the
 * definition above, stamped at the day's last reading, or at the day's noon
 * in the profile zone when that reading's own zone files it under another
 * profile day: who reads the day back off the stamp gets the same day. For a
 * reader that
 * averages rows per day or week (a summary, a report row, a prompt block):
 * an average of day values is a day value, an average of raw steps chunks is
 * not.
 *
 * `capped` says the rows were cut by a row cap, newest first: the oldest day
 * then holds only its late readings, and a fraction of a day total is not a
 * day value, so that day is left out.
 */
export function dayValueReadings(
  type: MeasurementType,
  rows: readonly DayValueSourceRow[],
  tz: string,
  priorityJson: unknown,
  { capped = false }: { capped?: boolean } = {},
): Array<{ value: number; measuredAt: Date }> {
  const lastAt = new Map<string, Date>();
  let oldest: string | null = null;
  for (const row of rows) {
    const day = readingDayKey(row.measuredAt, row.timeZone, tz);
    const seen = lastAt.get(day);
    if (!seen || row.measuredAt > seen) lastAt.set(day, row.measuredAt);
    if (oldest === null || day < oldest) oldest = day;
  }
  if (capped && oldest !== null) lastAt.delete(oldest);
  return buildMeasurementDailySeries(
    type,
    rows.map((row) => ({
      value: row.value,
      at: row.measuredAt,
      source: row.source,
      deviceType: row.deviceType,
      ingestTokenId: row.ingestTokenId,
      sleepStage: row.sleepStage ?? null,
      externalId: row.externalId,
      timeZone: row.timeZone ?? null,
    })),
    tz,
    priorityJson,
  )
    .filter((point) => lastAt.has(point.day))
    .map((point) => {
      const last = lastAt.get(point.day)!;
      return {
        value: point.value,
        measuredAt:
          userDayKey(last, tz) === point.day
            ? last
            : canonicalDailyTimestamp(point.day, tz),
      };
    });
}
