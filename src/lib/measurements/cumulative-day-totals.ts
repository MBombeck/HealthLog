/**
 * The day totals of the summed types (steps, energy, distance), one source per
 * day, with the source and the time the day's total last changed on the
 * server.
 *
 * This is THE rule for what a day of a summed type holds, and every surface
 * that names one day's total reads it here or by the same three steps:
 *
 *   1. a reading belongs to the local day of its own zone, or of the
 *      profile's when it carries none (`readingWallSql`). Never the UTC day:
 *      the iPhone stamps a day's total on local midnight and a watch service
 *      on local noon, so away from UTC one local day lies in two UTC days;
 *   2. each source's readings of the day are added up;
 *   3. the day keeps one source, the first in the person's order, one that
 *      counted nothing last (`canonicalSourceOrderSql`).
 *
 * An account with an iPhone and a Garmin watch therefore reads one of the two
 * per day, never their sum. The "per day" chart (`readLiveBuckets` in
 * `daily-series-read.ts`) and the day page (`daily-stats.ts`) fold by the same
 * steps; the DAY rollups do not (their buckets are UTC days), so no figure for
 * one day of a summed type comes from them.
 *
 * What the reads here add over the chart's is the provenance a day total needs
 * to be shown honestly while the day is still running: which source the total
 * is from, and `lastUpdatedAt`, the newest `updated_at` among that source's
 * rows of the day. A provider that reports the day as one total (Garmin,
 * Withings, a Gadgetbridge import) rewrites that row when its total moves; a
 * rewrite with the same value keeps the stamp
 * (`measurements_noop_update_keeps_stamps`). So this is when the running total
 * last changed on the server: never later than the truth, which is what
 * "updated" may claim on the card.
 */
import type {
  MeasurementSource,
  MeasurementType,
  PrismaClient,
} from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  oneExternalWriterPerHourSql,
  canonicalSourceOrderSql,
} from "@/lib/analytics/source-rank-sql";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { mean, roundStable2 } from "@/lib/stats/central";
import { isValidTimezone, shiftDateKey, userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";
import { readingWallSql } from "@/lib/tz/reading-zone-sql";
import { resolveUserTimezone } from "@/lib/tz/resolver";

/** One local day's canonical total. */
export interface CumulativeDayTotal {
  /** Local calendar day, `YYYY-MM-DD`, in the zone the read was cut in. */
  dateKey: string;
  /** The day's total from `source`. */
  total: number;
  /** The source the person's source order picked for the day. */
  source: MeasurementSource;
  /** The newest reading of the picked source on that day. */
  measuredAt: Date;
  /** Newest `updated_at` among the picked source's rows of the day. */
  lastUpdatedAt: Date;
  /**
   * The day is not over where one of its readings was taken, so the total may
   * still grow. Read off the readings' own zones: after a flight west the
   * profile's zone is already on the next day while this one still runs.
   */
  running: boolean;
}

/** The summed types among `types`. */
export function summedTypesOf<T extends string>(types: readonly T[]): T[] {
  return types.filter((type) =>
    CUMULATIVE_HK_TYPES.has(type as unknown as MeasurementType),
  );
}

/**
 * The wall clock of a reading of `m`, and whether its day has begun there: no
 * read here names a day that is still to come where its reading was taken.
 */
function readingClock(timeZone: string, now: Date) {
  const wall = readingWallSql("m", timeZone);
  // The same clock at `now`: its day is today where the reading was taken.
  const wallNow = Prisma.sql`((${now}::timestamp AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(m."time_zone", ${timeZone}))`;
  return {
    wall,
    begun: Prisma.sql`${wall}::date <= ${wallNow}::date`,
    running: Prisma.sql`${wall}::date = ${wallNow}::date`,
  };
}

/**
 * The steps of the rule as two common table expressions over `measurements m`:
 * `per_source` adds each source's readings up per local day, `picked` keeps
 * the day's one source. `rows` says which readings are folded, `scope` the
 * same for the one-writer rule, which sees whole days whatever `rows` cuts.
 */
function pickedDaysSql(opts: {
  types: readonly MeasurementType[];
  timeZone: string;
  priorityJson: unknown;
  now: Date;
  rows: Prisma.Sql;
  scope: Prisma.Sql;
}): Prisma.Sql {
  const { types, rows, scope } = opts;
  const clock = readingClock(opts.timeZone, opts.now);
  // Code-built SQL over closed enum literals (`assertEnumLiteral` inside).
  const pickOrder = Prisma.raw(
    canonicalSourceOrderSql({
      priorityJson: opts.priorityJson,
      alias: "p",
      value: "p.total",
      onlyType: types.length === 1 ? types[0] : undefined,
    }),
  );
  return Prisma.sql`
    per_source AS (
      SELECT
        m."type",
        m."source",
        to_char(${clock.wall}, 'YYYY-MM-DD') AS day,
        SUM(m."value")::double precision AS total,
        MAX(m."updated_at") AS last_updated_at,
        MAX(m."measured_at") AS measured_at,
        BOOL_OR(${clock.running}) AS running
      FROM measurements m
      WHERE ${rows}
        AND ${clock.begun}
        AND ${oneExternalWriterPerHourSql({ alias: "m", scope, types })}
      GROUP BY m."type", m."source", 3
    ),
    picked AS (
      SELECT DISTINCT ON (p."type", p.day) p.*
      FROM per_source p
      ORDER BY p."type", p.day, ${pickOrder}
    )`;
}

/**
 * The statement {@link readCanonicalCumulativeDayTotals} sends. Exported so a
 * test can run exactly what the reader runs.
 */
export function canonicalCumulativeDayTotalsSql(opts: {
  userId: string;
  types: readonly MeasurementType[];
  timeZone: string;
  /** Oldest local day, inclusive. */
  fromDateKey: string;
  /** Newest local day, inclusive; a day still to come gives nothing. */
  toDateKey: string;
  priorityJson: unknown;
  /** The instant a day is running at; now when left out. */
  now?: Date;
}): Prisma.Sql {
  const ofTypes = Prisma.sql`m."type" IN (${Prisma.join(
    opts.types.map((type) => Prisma.sql`${type}::measurement_type`),
  )})`;
  const timeZone = isValidTimezone(opts.timeZone) ? opts.timeZone : "UTC";
  const { dayStart } = localDayWindow(opts.fromDateKey, timeZone);
  const { dayEnd } = localDayWindow(opts.toDateKey, timeZone);
  // A reading that carries its own zone may sit on a different profile day,
  // so the scan is widened by the zone slack and the day is decided on the
  // reading's own wall clock, as `readLocalDayMinuteBuckets` does.
  const wideStart = new Date(dayStart.getTime() - READING_ZONE_SLACK_MS);
  const wideEnd = new Date(dayEnd.getTime() + READING_ZONE_SLACK_MS);
  const scope = Prisma.sql`m."user_id" = ${opts.userId}
    AND ${ofTypes}
    AND m."measured_at" >= ${wideStart}
    AND m."measured_at" < ${wideEnd}`;
  return Prisma.sql`
    WITH ${pickedDaysSql({
      types: opts.types,
      timeZone,
      priorityJson: opts.priorityJson,
      now: opts.now ?? new Date(),
      rows: Prisma.sql`${scope}
        AND m."deleted_at" IS NULL
        AND (
          m."time_zone" IS NOT NULL
          OR (m."measured_at" >= ${dayStart} AND m."measured_at" < ${dayEnd})
        )`,
      scope,
    })}
    SELECT
      p."type"::text AS type,
      p.day,
      p."source"::text AS source,
      p.total,
      p.measured_at,
      p.last_updated_at,
      p.running
    FROM picked p
    WHERE p.day >= ${opts.fromDateKey} AND p.day <= ${opts.toDateKey}
    ORDER BY p."type", p.day
  `;
}

/**
 * The canonical day totals of `type` over `[fromDateKey, toDateKey]`, oldest
 * first. A day without a reading is absent, not zero.
 */
export async function readCanonicalCumulativeDayTotals(opts: {
  userId: string;
  type: MeasurementType;
  timeZone: string;
  fromDateKey: string;
  toDateKey: string;
  priorityJson: unknown;
  now?: Date;
  db?: PrismaClient;
}): Promise<CumulativeDayTotal[]> {
  const rows = await (opts.db ?? prisma).$queryRaw<
    Array<{
      day: string;
      source: string;
      total: number;
      measured_at: Date;
      last_updated_at: Date;
      running: boolean;
    }>
  >(canonicalCumulativeDayTotalsSql({ ...opts, types: [opts.type] }));
  return rows.map((r) => ({
    dateKey: r.day,
    total: Number(r.total),
    source: r.source as MeasurementSource,
    measuredAt: new Date(r.measured_at),
    lastUpdatedAt: new Date(r.last_updated_at),
    running: r.running,
  }));
}

/** A type's day total as a headline or a sparkline point. */
export interface NewestDayTotal {
  type: MeasurementType;
  dateKey: string;
  total: number;
  /** The newest reading of the picked source on that day. */
  measuredAt: Date;
}

/**
 * The newest `days` day totals of each of `types`, however long ago they are,
 * oldest first: a tile's headline (one day) and its sparkline. A type without
 * a reading is absent. `since` drops a type whose newest reading is older than
 * it; `before` reads the totals as they stood before that instant.
 *
 * The days are found from the newest reading down, one index probe per type
 * (written as `liveTypeDescent` writes it, for the reasons given there), and
 * only the readings of those days are folded. For more than one day the DAY
 * rollups say how far back that is: they know which UTC days hold readings,
 * and one local day lies in at most two of them.
 */
export async function readNewestDayTotals(opts: {
  userId: string;
  types: readonly MeasurementType[];
  timeZone: string;
  priorityJson: unknown;
  days?: number;
  since?: Date | null;
  before?: Date | null;
  db?: PrismaClient;
}): Promise<NewestDayTotal[]> {
  const { userId, types, since, before } = opts;
  if (types.length === 0) return [];
  const days = opts.days ?? 1;
  const timeZone = isValidTimezone(opts.timeZone) ? opts.timeZone : "UTC";
  const now = before ?? new Date();
  const live = Prisma.sql`m."user_id" = (SELECT ${userId}::text)
    AND m."deleted_at" IS NULL
    ${before ? Prisma.sql`AND m."measured_at" < ${before}` : Prisma.empty}`;
  // The newest day may have begun up to a day and the zone slack before the
  // newest reading: three days hold it whole.
  const oldest =
    days === 1
      ? Prisma.sql`n.at - interval '3 days'`
      : Prisma.sql`LEAST(
          n.at - make_interval(days => ${days + 2}::int),
          (
            SELECT MIN(b."bucket_start") AT TIME ZONE 'UTC' - interval '1 day'
            FROM (
              SELECT DISTINCT r."bucket_start"
              FROM measurement_rollups r
              WHERE r."user_id" = ${userId}
                AND r."type" = n.type
                AND r."granularity" = 'DAY'
                AND r."bucket_start" <= n.at AT TIME ZONE 'UTC'
              ORDER BY r."bucket_start" DESC
              LIMIT ${2 * days + 1}
            ) b
          )
        )`;
  const rows = await (opts.db ?? prisma).$queryRaw<
    Array<{
      type: MeasurementType;
      day: string;
      total: number;
      measured_at: Date;
    }>
  >`
    WITH newest AS (
      SELECT mt."type" AS type, l.at
      FROM unnest(${[...types]}::"measurement_type"[]) AS mt("type")
      CROSS JOIN LATERAL (
        SELECT m."measured_at" AS at
        FROM measurements m
        WHERE ${live}
          AND m."type" >= mt."type"
          AND m."type" <= mt."type"
          ${since ? Prisma.sql`AND m."measured_at" >= ${since}` : Prisma.empty}
          AND ${readingClock(timeZone, now).begun}
        ORDER BY m."type" ASC, m."measured_at" DESC
        LIMIT 1
      ) l
    ),
    -- Under the table's own name, so the fold and the one-writer rule below
    -- read these few days and nothing else of the account.
    measurements AS MATERIALIZED (
      SELECT d.*
      FROM (SELECT n.type, n.at, ${oldest} AS oldest FROM newest n) n
      CROSS JOIN LATERAL (
        SELECT m.*
        FROM measurements m
        WHERE ${live}
          AND m."type" >= n.type
          AND m."type" <= n.type
          AND m."measured_at" >= n.oldest
          AND m."measured_at" <= n.at
        ORDER BY m."type" ASC, m."measured_at" DESC
      ) d
    ),
    ${pickedDaysSql({
      types,
      timeZone,
      priorityJson: opts.priorityJson,
      now,
      rows: Prisma.sql`TRUE`,
      scope: Prisma.sql`TRUE`,
    })}
    SELECT q."type"::text AS type, q.day, q.total, q.measured_at
    FROM (
      SELECT p.*,
        ROW_NUMBER() OVER (PARTITION BY p."type" ORDER BY p.day DESC) AS back
      FROM picked p
    ) q
    WHERE q.back <= ${days}
    ORDER BY q."type", q.day
  `;
  return rows.map((row) => ({
    type: row.type,
    dateKey: row.day,
    total: Number(row.total),
    measuredAt: new Date(row.measured_at),
  }));
}

interface FinishedDaysQuery {
  userId: string;
  types: readonly MeasurementType[];
  timeZone: string;
  priorityJson: unknown;
  now: Date;
}

/** Each type's totals of the days in the span that have ended, oldest first. */
async function readFinishedDays(
  opts: FinishedDaysQuery & { fromDateKey: string; toDateKey: string },
): Promise<Map<string, Array<{ day: string; total: number }>>> {
  const rows = await prisma.$queryRaw<
    Array<{ type: string; day: string; total: number; running: boolean }>
  >(canonicalCumulativeDayTotalsSql(opts));
  return Map.groupBy(
    rows
      .filter((row) => !row.running)
      .map(({ type, day, total }) => ({ type, day, total: Number(total) })),
    (row) => row.type,
  );
}

/**
 * The mean of each type's day totals over the thirty days that start 395 days
 * ago: the same month a year back, as `avg30LastYear` names it. A type without
 * a total in those days is absent.
 */
export async function readYearAgoDayMeans(
  opts: FinishedDaysQuery,
): Promise<Map<string, number>> {
  if (opts.types.length === 0) return new Map();
  const today = userDayKey(opts.now, opts.timeZone);
  const totals = await readFinishedDays({
    ...opts,
    fromDateKey: shiftDateKey(today, -395),
    toDateKey: shiftDateKey(today, -366),
  });
  return new Map(
    [...totals].map(([type, days]) => [
      type,
      mean(days.map((row) => row.total))!,
    ]),
  );
}

export interface CompletedDayMeans {
  avg7: number | null;
  avg30: number | null;
  /** The thirty completed days before those of `avg30`. */
  avg30LastMonth: number | null;
}

/**
 * The seven- and thirty-day means of each type's day totals over the days
 * that have ended, back from yesterday on the person's calendar. A day still
 * running is part of a total: averaged in as a whole day it pulled every mean
 * down each morning. After a flight west yesterday may still run where the
 * readings were taken, so the readings say which day has ended. One statement
 * whatever the number of types; a type without a total in the last 60 days is
 * absent.
 */
export async function readCompletedDayMeans(
  opts: FinishedDaysQuery,
): Promise<Map<string, CompletedDayMeans>> {
  const out = new Map<string, CompletedDayMeans>();
  if (opts.types.length === 0) return out;
  const today = userDayKey(opts.now, opts.timeZone);
  const back = (days: number) => shiftDateKey(today, -days);
  const totals = await readFinishedDays({
    ...opts,
    fromDateKey: back(60),
    toDateKey: back(1),
  });
  for (const [type, days] of totals) {
    const meanOver = (from: string, to: string) =>
      mean(
        days
          .filter((row) => row.day >= from && row.day <= to)
          .map((row) => row.total),
      );
    out.set(type, {
      avg7: meanOver(back(7), back(1)),
      avg30: meanOver(back(30), back(1)),
      avg30LastMonth: meanOver(back(60), back(31)),
    });
  }
  return out;
}

/**
 * Put the completed days' means into a summaries block: a summed type is
 * averaged per day, like its headline, and not per reading.
 */
export function applyCompletedDayMeans(
  summaries: Record<
    string,
    {
      avg7: number | null;
      avg30: number | null;
      avg30LastMonth?: number | null;
    }
  >,
  means: ReadonlyMap<string, CompletedDayMeans>,
): void {
  for (const [type, summary] of Object.entries(summaries)) {
    if (summedTypesOf([type]).length === 0) continue;
    const days = means.get(type);
    summary.avg7 = roundStable2(days?.avg7 ?? null);
    summary.avg30 = roundStable2(days?.avg30 ?? null);
    if ("avg30LastMonth" in summary) {
      summary.avg30LastMonth = roundStable2(days?.avg30LastMonth ?? null);
    }
  }
}

/** Read the summed types' completed-day means and put them into `summaries`. */
export async function averageFinishedDays(
  userId: string,
  summaries: Parameters<typeof applyCompletedDayMeans>[0],
  now: Date,
): Promise<void> {
  const types = summedTypesOf(Object.keys(summaries)) as MeasurementType[];
  if (types.length === 0) return;
  const [timeZone, priorityJson] = await Promise.all([
    resolveUserTimezone(userId),
    loadUserSourcePriority(userId),
  ]);
  applyCompletedDayMeans(
    summaries,
    await readCompletedDayMeans({ userId, types, timeZone, priorityJson, now }),
  );
}
