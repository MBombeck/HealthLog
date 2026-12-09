/**
 * Resting pulse and HRV from the night, the way the wearables that publish a
 * recovery score read them: the mean of the readings taken while the person
 * slept, scored against the same mean over the person's own earlier nights.
 *
 *   - The night is the main sleep session the sleep engine reconstructs
 *     (`readSleepNights`), from falling asleep to waking.
 *   - HRV prefers RMSSD (`HRV_RMSSD`) and falls back to SDNN
 *     (`HEART_RATE_VARIABILITY`). The two estimators are never mixed: a
 *     night is scored against nights of the same measure only.
 *   - The pulse is the night's `PULSE` mean.
 *   - The baseline is the device's own: nights are grouped by the writer
 *     (source and device type) that measured them, and the night scored is
 *     judged only against earlier nights from that writer. A new device
 *     starts its baseline afresh, because a change of sensor or sampling
 *     density moves the level of both measures.
 *   - Fewer than seven earlier nights from that writer, and the night
 *     measure stands aside; the readiness blend then falls back to the
 *     day's value as before.
 *
 * Method: Bevel and Athlytic read HRV and resting pulse from the sleep
 * window against a 60-day baseline; RMSSD is the vagally mediated index
 * Plews et al. 2013 recommend for monitoring (Sports Med 43:773-781).
 *
 * Server-only.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { SleepNight } from "@/lib/analytics/sleep-night";
import { readSleepNights } from "@/lib/measurements/list/sleep-nights";
import { combineHourCells } from "@/lib/measurements/day-mean";
import { usesHourlyMeanDay } from "@/lib/measurements/day-statistic";
import { plausibleMetricRange } from "@/lib/measurements/value-domain";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { MS_PER_DAY } from "@/lib/time-constants";

import { buildBaselineBand } from "./baseline";

/** Nights the night measures are baselined over (Bevel, Athlytic). */
export const READINESS_NIGHT_BASELINE_NIGHTS = 60;
/** Earlier nights from the same writer before a night measure counts. */
export const READINESS_NIGHT_MIN_NIGHTS = 7;
/** Awake time inside the session that still widens the window, in minutes. */
const MAX_AWAKE_IN_WINDOW_MIN = 120;

export type NightMeasure = "HRV_RMSSD" | "HEART_RATE_VARIABILITY" | "PULSE";

/** The HRV estimators in the order they are preferred. */
export const NIGHT_HRV_LADDER: readonly NightMeasure[] = [
  "HRV_RMSSD",
  "HEART_RATE_VARIABILITY",
];

export interface NightWindow {
  /** Wake day, `YYYY-MM-DD` in the account's zone. */
  night: string;
  start: Date;
  end: Date;
}

/** One night's mean of one measure from one writer. */
export interface NightMean {
  night: string;
  writer: string;
  mean: number;
  count: number;
  lastAt: Date;
}

/** A vital read from the night, in the shape the readiness blend scores. */
export interface NightVital {
  measure: NightMeasure;
  /** The scored night's mean. */
  today: number;
  /** Wake day of the scored night. */
  day: string;
  lastAt: Date;
  center: number;
  spread: number;
  /** Earlier nights from the same writer behind the baseline. */
  historyNights: number;
}

/**
 * The main session of each night as a window: from its wake instant back by
 * its time asleep plus the awake time inside it (capped). A night without a
 * main session (a day of naps alone) has no window. Pure.
 */
export function nightWindowsOf(nights: readonly SleepNight[]): NightWindow[] {
  const out: NightWindow[] = [];
  for (const n of nights) {
    const main = n.mainSession;
    if (!main || !(main.asleepMinutes > 0)) continue;
    const awake = Math.min(n.awakeMinutes ?? 0, MAX_AWAKE_IN_WINDOW_MIN);
    const minutes = main.asleepMinutes + awake;
    out.push({
      night: n.night,
      start: new Date(main.end.getTime() - minutes * 60_000),
      end: main.end,
    });
  }
  return out;
}

/**
 * Score the newest night of one measure against the earlier nights of the
 * writer that measured it. Null when the newest night has no reading, or
 * the writer has fewer than {@link READINESS_NIGHT_MIN_NIGHTS} earlier
 * nights. Pure; exported for tests.
 */
export function scoreNewestNight(
  means: readonly NightMean[],
  measure: NightMeasure,
): NightVital | null {
  if (means.length === 0) return null;
  const newestNight = means.reduce(
    (a, m) => (m.night > a ? m.night : a),
    means[0]!.night,
  );
  // The writer of the newest night: the one with the most readings that
  // night, the name breaking a tie so the pick is stable.
  const tonight = means
    .filter((m) => m.night === newestNight)
    .sort((a, b) => b.count - a.count || a.writer.localeCompare(b.writer));
  const scored = tonight[0]!;
  const earlier = means
    .filter((m) => m.writer === scored.writer && m.night < newestNight)
    .sort((a, b) => (a.night < b.night ? 1 : -1))
    .slice(0, READINESS_NIGHT_BASELINE_NIGHTS);
  if (earlier.length < READINESS_NIGHT_MIN_NIGHTS) return null;
  const band = buildBaselineBand(
    earlier.map((m) => m.mean),
    measure === "PULSE" ? "PULSE" : measure,
  );
  if (!band || !Number.isFinite(band.center)) return null;
  return {
    measure,
    today: scored.mean,
    day: newestNight,
    lastAt: scored.lastAt,
    center: band.center,
    spread: band.spread,
    historyNights: earlier.length,
  };
}

/**
 * Each night's mean of one measure per writer, in one statement over every
 * window. A pulse night is the mean of its hours' means, weighed by the
 * pulse day-mean method (`combineHourCells`), so an hourly bucket and a
 * burst of single readings count as the hours they cover; HRV is the plain
 * mean. `measured_at` is a naive UTC timestamp, so the window edges go in as
 * UTC wall-clock literals.
 */
async function readNightMeans(
  userId: string,
  type: NightMeasure,
  windows: readonly NightWindow[],
): Promise<NightMean[]> {
  if (windows.length === 0) return [];
  const stamp = (d: Date) => d.toISOString().replace("Z", "");
  const range = plausibleMetricRange(type);
  const cells = await prisma.$queryRaw<
    Array<{
      idx: bigint;
      writer: string;
      sum: number;
      n: bigint;
      last_at: Date;
    }>
  >`
    SELECT w.idx,
           m."source"::text || ':' || coalesce(m."device_type", '') AS writer,
           sum(m."value")::float8 AS sum,
           count(*) AS n,
           max(m."measured_at") AS last_at
    FROM unnest(
      ${windows.map((w) => stamp(w.start))}::timestamp[],
      ${windows.map((w) => stamp(w.end))}::timestamp[]
    ) WITH ORDINALITY AS w(s, e, idx)
    JOIN "measurements" m
      ON m."user_id" = ${userId}
     AND m."type" = ${type}::measurement_type
     AND m."deleted_at" IS NULL
     AND m."measured_at" >= w.s
     AND m."measured_at" < w.e
     ${range ? Prisma.sql`AND m."value" BETWEEN ${range.min} AND ${range.max}` : Prisma.empty}
    GROUP BY w.idx, writer, date_trunc('hour', m."measured_at")
  `;
  const nights = new Map<
    string,
    {
      idx: number;
      writer: string;
      hours: { sum: number; n: number }[];
      lastAt: Date;
    }
  >();
  for (const c of cells) {
    const key = `${c.idx}|${c.writer}`;
    const night = nights.get(key) ?? {
      idx: Number(c.idx),
      writer: c.writer,
      hours: [],
      lastAt: c.last_at,
    };
    night.hours.push({ sum: c.sum, n: Number(c.n) });
    if (c.last_at > night.lastAt) night.lastAt = c.last_at;
    nights.set(key, night);
  }
  const out: NightMean[] = [];
  for (const night of nights.values()) {
    const count = night.hours.reduce((total, h) => total + h.n, 0);
    const mean = usesHourlyMeanDay(type)
      ? combineHourCells(night.hours)
      : night.hours.reduce((total, h) => total + h.sum, 0) / count;
    if (mean === null) continue;
    out.push({
      night: windows[night.idx - 1]!.night,
      writer: night.writer,
      mean,
      count,
      lastAt: night.lastAt,
    });
  }
  return out;
}

export interface NightReads {
  /** The nights read, oldest first (sleep debt reads them too). */
  nights: SleepNight[];
  hrv: NightVital | null;
  rhr: NightVital | null;
}

/**
 * Read the nights of the baseline window and score the newest night's HRV
 * (RMSSD first, else SDNN) and pulse. `now` bounds the read, so a past day's
 * parts see nothing after that day.
 */
export async function readNightVitals(
  userId: string,
  tz: string,
  now: Date,
): Promise<NightReads> {
  const priorityJson = await loadUserSourcePriority(userId);
  const nights = await readSleepNights(userId, tz, priorityJson, {
    from: new Date(
      now.getTime() - (READINESS_NIGHT_BASELINE_NIGHTS + 2) * MS_PER_DAY,
    ),
    to: now,
    maxNights: READINESS_NIGHT_BASELINE_NIGHTS + 1,
    newest: true,
  });
  const windows = nightWindowsOf(nights);
  let hrv: NightVital | null = null;
  for (const measure of NIGHT_HRV_LADDER) {
    hrv = scoreNewestNight(
      await readNightMeans(userId, measure, windows),
      measure,
    );
    if (hrv) break;
  }
  const rhr = scoreNewestNight(
    await readNightMeans(userId, "PULSE", windows),
    "PULSE",
  );
  return { nights, hrv, rhr };
}
