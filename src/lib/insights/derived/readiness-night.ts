/**
 * Resting pulse and HRV from the night, the way the wearables that publish a
 * recovery score read them: the mean of the readings taken while the person
 * slept, scored against the same mean over the person's own earlier nights.
 *
 *   - The night is the main sleep session the sleep engine reconstructs
 *     (`readSleepNights`), from falling asleep to waking.
 *   - HRV is the account's one measure (`hrv-measure.ts`: RMSSD whenever
 *     it has any, SDNN only without). The two estimators are never mixed: a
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
import { Prisma, type MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  reconstructSleepNights,
  type SleepNight,
  type SleepStageRow,
} from "@/lib/analytics/sleep-night";
import { combineHourCells } from "@/lib/measurements/day-mean";
import { usesHourlyMeanDay } from "@/lib/measurements/day-statistic";
import { liveTypeDescent } from "@/lib/measurements/live-type-descent";
import { plausibleMetricRange } from "@/lib/measurements/value-domain";
import { MS_PER_DAY } from "@/lib/time-constants";
import {
  trainingLoadFromCells,
  trainingLoadSql,
  type TrainingLoad,
  type TrainingLoadCell,
} from "@/lib/insights/training-load";

import { buildBaselineBand } from "./baseline";

/** Nights the night measures are baselined over (Bevel, Athlytic). */
export const READINESS_NIGHT_BASELINE_NIGHTS = 60;
/** Earlier nights from the same writer before a night measure counts. */
export const READINESS_NIGHT_MIN_NIGHTS = 7;
/** Awake time inside the session that still widens the window, in minutes. */
const MAX_AWAKE_IN_WINDOW_MIN = 120;

/** A measure read from the night: HRV, pulse, and the dampers' measures. */
export type NightMeasure = MeasurementType;

/** How far back the sleep rows reach: the baseline nights and two spare. */
export const READINESS_NIGHT_READ_MS =
  (READINESS_NIGHT_BASELINE_NIGHTS + 2) * MS_PER_DAY;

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
 * no writer of it has {@link READINESS_NIGHT_MIN_NIGHTS} earlier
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
  // night (the name breaking a tie, so the pick is stable) among those with
  // enough earlier nights of their own. A second device that wrote more that
  // night but has no baseline yet does not hide the main device's.
  const tonight = means
    .filter((m) => m.night === newestNight)
    .sort((a, b) => b.count - a.count || a.writer.localeCompare(b.writer));
  const earlierOf = (writer: string) =>
    means
      .filter((m) => m.writer === writer && m.night < newestNight)
      .sort((a, b) => (a.night < b.night ? 1 : -1))
      .slice(0, READINESS_NIGHT_BASELINE_NIGHTS);
  let scored: NightMean | null = null;
  let earlier: NightMean[] = [];
  for (const candidate of tonight) {
    const own = earlierOf(candidate.writer);
    if (own.length >= READINESS_NIGHT_MIN_NIGHTS) {
      scored = candidate;
      earlier = own;
      break;
    }
  }
  if (!scored) return null;
  const band = buildBaselineBand(
    earlier.map((m) => m.mean),
    measure,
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
  types: readonly NightMeasure[],
  windows: readonly NightWindow[],
  load: Prisma.Sql,
  now: Date,
): Promise<{
  means: Map<NightMeasure, NightMean[]>;
  latest: Map<NightMeasure, Date>;
  load: TrainingLoadCell[];
}> {
  const out = new Map<NightMeasure, NightMean[]>();
  const latest = new Map<NightMeasure, Date>();
  if (windows.length === 0 || types.length === 0) {
    return {
      means: out,
      latest,
      load: await prisma.$queryRaw<TrainingLoadCell[]>(load),
    };
  }
  const stamp = (d: Date) => d.toISOString().replace("Z", "");
  // Each type keeps its own plausible range, and its newest reading keeps to
  // the same bounds: an implausible value never makes a quiet type look
  // current.
  const bounds = types.map((type) => plausibleMetricRange(type));
  const measures = Prisma.sql`unnest(
      ${[...types]}::text[],
      ${bounds.map((b) => b?.min ?? null)}::float8[],
      ${bounds.map((b) => b?.max ?? null)}::float8[]
    ) AS lt("type", lo, hi)`;
  const type = Prisma.sql`lt."type"::measurement_type`;
  // A CASE, not `lo IS NULL OR …`: the planner sizes that as one reading in
  // two hundred, and with so few rows expected it read a whole type to sort it.
  const plausible = Prisma.sql`AND CASE WHEN lt.lo IS NULL THEN TRUE ELSE m."value" BETWEEN lt.lo AND lt.hi END`;
  // Each night walks its own hours of the live index per type; as a plain
  // join Postgres compared every reading of the account with every night.
  //
  // The training load rides in the same statement (`trainingLoadSql`), so
  // the night and the load cost the hot routes one round trip between them.
  const rows = await prisma.$queryRaw<
    Array<{
      kind: "night" | "latest" | TrainingLoadCell["kind"];
      idx: bigint;
      type: NightMeasure;
      writer: string;
      sum: number;
      n: bigint;
      last_at: Date;
      day: string;
      v: number | null;
    }>
  >`
    SELECT 'night' AS kind, w.idx,
           m."type"::text AS type,
           m."source"::text || ':' || coalesce(m."device_type", '') AS writer,
           sum(m."value")::float8 AS sum,
           count(*) AS n,
           max(m."measured_at") AS last_at,
           NULL::text AS day, NULL::float8 AS v
    FROM unnest(
      ${windows.map((w) => stamp(w.start))}::timestamp[],
      ${windows.map((w) => stamp(w.end))}::timestamp[]
    ) WITH ORDINALITY AS w(s, e, idx)
    CROSS JOIN ${measures}
    CROSS JOIN LATERAL (
      SELECT m."type", m."value", m."measured_at", m."source", m."device_type"
      FROM "measurements" m
      ${liveTypeDescent(userId, type, "newest", Prisma.sql`w.s`, Prisma.sql`w.e`, plausible)}
    ) AS m
    WHERE m."measured_at" < w.e
    GROUP BY w.idx, m."type", writer, date_trunc('hour', m."measured_at")
    UNION ALL
    SELECT 'latest', NULL, lt."type", NULL, NULL, NULL, x.last_at, NULL, NULL
    FROM ${measures}
    CROSS JOIN LATERAL (
      SELECT m."measured_at" AS last_at
      FROM "measurements" m
      ${liveTypeDescent(userId, type, "newest", null, Prisma.sql`${stamp(now)}::timestamp`, plausible)}
      LIMIT 1
    ) AS x
    UNION ALL
    SELECT l.kind, NULL, NULL, NULL, NULL, NULL, NULL, l.day, l.v
    FROM (${load}) AS l
  `;
  const cells = rows.filter((r) => r.kind === "night");
  for (const r of rows) {
    if (r.kind === "latest") latest.set(r.type, r.last_at);
  }
  const nights = new Map<
    string,
    {
      idx: number;
      type: NightMeasure;
      writer: string;
      hours: { sum: number; n: number }[];
      lastAt: Date;
    }
  >();
  for (const c of cells) {
    const key = `${c.type}|${c.idx}|${c.writer}`;
    const night = nights.get(key) ?? {
      idx: Number(c.idx),
      type: c.type,
      writer: c.writer,
      hours: [],
      lastAt: c.last_at,
    };
    night.hours.push({ sum: c.sum, n: Number(c.n) });
    if (c.last_at > night.lastAt) night.lastAt = c.last_at;
    nights.set(key, night);
  }
  for (const night of nights.values()) {
    const count = night.hours.reduce((total, h) => total + h.n, 0);
    const mean = usesHourlyMeanDay(night.type)
      ? combineHourCells(night.hours)
      : night.hours.reduce((total, h) => total + h.sum, 0) / count;
    if (mean === null) continue;
    const list = out.get(night.type) ?? [];
    list.push({
      night: windows[night.idx - 1]!.night,
      writer: night.writer,
      mean,
      count,
      lastAt: night.lastAt,
    });
    out.set(night.type, list);
  }
  return {
    means: out,
    latest,
    load: rows
      .filter((r) => r.kind !== "night" && r.kind !== "latest")
      .map((r) => ({
        kind: r.kind as TrainingLoadCell["kind"],
        day: r.day,
        v: r.v,
      })),
  };
}

/**
 * The nights of the baseline window, reconstructed from the sleep rows the
 * caller already read (the sleep score reads the same rows), newest
 * {@link READINESS_NIGHT_BASELINE_NIGHTS} + 1 nights, oldest first.
 */
export function readinessNights(
  rows: readonly SleepStageRow[],
  tz: string,
  priorityJson: unknown,
): SleepNight[] {
  return reconstructSleepNights([...rows], tz, priorityJson).slice(
    -(READINESS_NIGHT_BASELINE_NIGHTS + 1),
  );
}

/**
 * Score the newest night of each measure against the earlier nights of its
 * writer, every measure and the training load in one statement. A measure
 * without a scorable night is absent from the map. `latest` is each
 * measure's newest reading at or before `now`, night or day, so a caller can
 * tell a stale night from a type that went quiet without another read.
 */
export async function readNightVitals(
  userId: string,
  nights: readonly SleepNight[],
  measures: readonly NightMeasure[],
  now: Date,
  tz: string,
): Promise<{
  vitals: Map<NightMeasure, NightVital>;
  latest: Map<NightMeasure, Date>;
  load: TrainingLoad;
}> {
  const read = await readNightMeans(
    userId,
    measures,
    nightWindowsOf(nights),
    trainingLoadSql(userId, now, tz),
    now,
  );
  const vitals = new Map<NightMeasure, NightVital>();
  for (const measure of measures) {
    const vital = scoreNewestNight(read.means.get(measure) ?? [], measure);
    if (vital) vitals.set(measure, vital);
  }
  return {
    vitals,
    latest: read.latest,
    load: trainingLoadFromCells(read.load, now, tz),
  };
}
