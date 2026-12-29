/**
 * Shared daily-series reader for the chart surfaces.
 *
 * Serves the `GET /api/measurements?aggregate=daily&source=rollup` contract
 * and the batched series endpoint (`GET /api/measurements/series-batch`) from
 * one path, so both read the same numbers. Windows up to the DAY cap are
 * folded live, one row per local calendar day of the user (#1026); longer
 * windows step up to the WEEK / MONTH / YEAR rollup tier. The returned rows
 * match the wire shape the chart client consumes (`{ type, value,
 * measuredAt, count, minValue?, maxValue? }`), with `measuredAt` the instant
 * of the bucket's local midnight.
 */
import { loadUserWeekStart } from "@/lib/user-format-preferences";
import { type IsoWeekday, sqlWeekStart } from "@/lib/week-start";
import { readingWallSql } from "@/lib/tz/reading-zone-sql";
import { prisma } from "@/lib/db";
import {
  BUCKET_CAP,
  type AggregateGrain,
} from "@/lib/measurements/range-aggregation";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import {
  hourWeightSql,
  weightedHourMeanSql,
} from "@/lib/measurements/day-mean";
import { HOURLY_MEAN_DAY_TYPES } from "@/lib/measurements/day-statistic";
import { withoutReadinessSql } from "@/lib/measurements/computed-readiness";
import { COMPUTED_READINESS } from "@/lib/sharing/scope";
import { readTieredRollupSeries } from "@/lib/rollups/measurement-read-wmy";
import {
  oneExternalWriterPerHourSql,
  canonicalSourceOrderSql,
} from "@/lib/analytics/source-rank-sql";
import { annotate } from "@/lib/logging/context";
import { isPapType } from "@/lib/sleep/pap-nights";
import { isValidTimezone, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import {
  BP_DAY_START_HOUR,
  BP_PART_HOURS,
  type BpPartOfDay,
} from "@/lib/analytics/bp-time-of-day";
import { Prisma } from "@/generated/prisma/client";

/** Wire row the chart-data client consumes — mirrors the route's shape. */
export interface DailySeriesRow {
  type: string;
  value: number;
  measuredAt: string;
  count?: number;
  minValue?: number | null;
  maxValue?: number | null;
}

/**
 * Read one type's daily series for `[from, to]`, one row per local day of
 * the user (or per tier bucket when the window exceeds the DAY cap).
 *
 * `priorityJson` is the user's source-priority ladder (load once per
 * request via `loadUserSourcePriority` and thread it across types so the
 * batched reader doesn't re-query it per type). `cap` defaults to the
 * daily bucket ceiling.
 */
export async function readDailySeries(opts: {
  userId: string;
  type: MeasurementType;
  from: Date;
  to: Date;
  limit?: number;
  priorityJson: unknown;
  /** IANA zone the days are cut in; defaults to the user's own zone. */
  timeZone?: string;
  /** Only the readings of this part of the day (#1331). */
  partOfDay?: BpPartOfDay;
  /**
   * Only this source's readings: one device's own score, never filled in
   * from another source on the days it did not write.
   */
  sourceEq?: MeasurementSource;
  /** The caller's grant does not open the stored readiness. */
  withoutReadiness?: boolean;
}): Promise<DailySeriesRow[]> {
  const { userId, type, from, to, priorityJson, partOfDay, sourceEq } = opts;
  const cap = Math.min(opts.limit ?? BUCKET_CAP.daily, BUCKET_CAP.daily);

  // v1.19.2 — whole-history step-up for very long ranges. When the
  // requested window holds more days than the DAY bucket cap can carry,
  // the daily path below would `LIMIT`/`slice` to `cap` (365) buckets and
  // silently drop the older history — a multi-year "Alle" range collapsed
  // to roughly the most recent year. Step UP the bucket tier
  // (DAY → WEEK → MONTH → YEAR) so the series spans the whole window
  // inside a sane point budget instead. The chart's own `bucketTimeSeries`
  // downsampler already renders week / month points for long ranges, so a
  // coarser server tier is the resolution it would have collapsed to
  // anyway — minus the truncation. Short / normal ranges (≤ cap days)
  // never enter this branch and stay byte-identical with the prior daily
  // path, so there is no perf regression for the common case.
  const windowDaysFull = Math.ceil(
    (to.getTime() - from.getTime()) / 86_400_000,
  );
  // A part of the day is folded live at every length: the rollups hold whole
  // days and cannot say which hour a reading was taken in.
  if (partOfDay) {
    return readPartOfDaySeries({ ...opts, partOfDay, windowDaysFull, cap });
  }
  // The rollups hold the canonical pick across sources, so one source alone
  // is folded live, weekly past the day cap like a part of the day. So is a
  // recovery without the stored readiness, which that pick may have chosen.
  const withoutReadiness =
    opts.withoutReadiness && type === COMPUTED_READINESS.type;
  // And so is a sleep apnea night: two sources' rows of one night may lie on
  // two UTC days, which the rollups would count as two nights.
  if (sourceEq || withoutReadiness || isPapType(type)) {
    const weekly = windowDaysFull > cap;
    return readLiveBuckets({
      userId,
      type,
      from,
      to,
      cap: weekly ? Math.ceil(windowDaysFull / 7) + 2 : cap,
      priorityJson,
      grain: weekly ? "weekly" : "daily",
      timeZone: opts.timeZone ?? (await resolveUserTimezone(userId)),
      sourceEq,
      withoutReadiness,
    });
  }
  if (windowDaysFull > cap) {
    // A rollup-table throw here (statement_timeout, deadlock, connection reset)
    // must not 500 the whole read — treat it as a coverage miss and fall
    // through to the daily path (which itself falls back to live SQL).
    let tiered: Awaited<ReturnType<typeof readTieredRollupSeries>> = null;
    try {
      tiered = await readTieredRollupSeries({
        userId,
        type,
        // v1.26.0 — pass the resolved `[from, to]` bounds so the tier
        // reads the REQUESTED window (which may be entirely historic), not a
        // trailing "to now" slice. `windowDaysFull` still gates entry above and
        // drives the tier width inside the reader.
        from,
        to,
        priorityJson,
      });
    } catch (err) {
      annotate({
        meta: {
          tiered_series_read_threw: true,
          tiered_series_read_error:
            err instanceof Error ? err.message : String(err),
          type,
        },
      });
    }
    if (tiered && tiered.rows.length > 0) {
      return withLiveHead(tiered, { userId, type, from, priorityJson, opts });
    }
    // Coverage miss at every tier — fall through to the daily path, which
    // folds the live table. The daily fallback still caps at `cap`; the
    // annotate below records that the long-range read could not step up so
    // a truncated daily slice is an explicit, logged outcome rather than a
    // silent one.
    annotate({
      meta: {
        tiered_series_coverage_miss: true,
        window_days: windowDaysFull,
        type,
      },
    });
  }

  // The daily series is cut at the user's own midnight (#1026). The DAY
  // rollup tier cannot serve it: its buckets are UTC days, so east of UTC a
  // sample shortly after local midnight counted on the previous day, and
  // every bucket's UTC-midnight start read as the previous local day west of
  // UTC. The 7-day chart buckets raw rows by the local day, so switching
  // ranges moved daily totals between neighbouring days. The live fold is
  // one pass per window (about 0.3 s for a year of per-minute samples,
  // measured against Postgres 16) and returns at most one row per day.
  const timeZone = opts.timeZone ?? (await resolveUserTimezone(userId));
  const rows = await readLiveBuckets({
    userId,
    type,
    from,
    to,
    cap,
    priorityJson,
    grain: "daily",
    timeZone,
  });
  annotate({
    action: { name: "measurement.list" },
    meta: { total: rows.length, type, aggregate: "daily", source: "live" },
  });
  return rows;
}

/**
 * The series of one part of the day: daily up to the day cap, weekly past it,
 * with room for every week of the window (blood pressure is a few readings a
 * day, so even ten years is one short fold).
 */
async function readPartOfDaySeries(opts: {
  userId: string;
  type: MeasurementType;
  from: Date;
  to: Date;
  priorityJson: unknown;
  timeZone?: string;
  partOfDay: BpPartOfDay;
  windowDaysFull: number;
  cap: number;
}): Promise<DailySeriesRow[]> {
  const weekly = opts.windowDaysFull > opts.cap;
  const rows = await readLiveBuckets({
    userId: opts.userId,
    type: opts.type,
    from: opts.from,
    to: opts.to,
    cap: weekly ? Math.ceil(opts.windowDaysFull / 7) + 2 : opts.cap,
    priorityJson: opts.priorityJson,
    grain: weekly ? "weekly" : "daily",
    timeZone: opts.timeZone ?? (await resolveUserTimezone(opts.userId)),
    partOfDay: opts.partOfDay,
  });
  annotate({
    action: { name: "measurement.list" },
    meta: {
      total: rows.length,
      type: opts.type,
      aggregate: weekly ? "weekly" : "daily",
      part_of_day: opts.partOfDay,
    },
  });
  return rows;
}

/**
 * The local wall clock a fold cuts its hours and days on, and the filter for
 * a part of the day. Without a part, the wall clock in the zone. With one,
 * only the readings whose local hour is inside the part, and the wall clock
 * moved back by the day's start hour, so a day runs from 04:00 and an
 * evening reading after midnight joins the evening before. Hours come from
 * the closed `BP_PART_HOURS` table and are bound as parameters.
 */
function localClockSql(
  timeZone: string,
  partOfDay: BpPartOfDay | undefined,
): { local: Prisma.Sql; filter: Prisma.Sql } {
  // The row's own zone when it has one (iOS #181), else the profile's.
  const wall = readingWallSql("m", timeZone);
  if (!partOfDay) return { local: wall, filter: Prisma.empty };
  const { startHour, endHour } = BP_PART_HOURS[partOfDay];
  const hour = Prisma.sql`EXTRACT(HOUR FROM ${wall})`;
  const filter =
    startHour < endHour
      ? Prisma.sql`AND ${hour} >= ${startHour} AND ${hour} < ${endHour}`
      : Prisma.sql`AND (${hour} >= ${startHour} OR ${hour} < ${endHour})`;
  return {
    local: Prisma.sql`(${wall} - make_interval(hours => ${BP_DAY_START_HOUR}::int))`,
    filter,
  };
}

/**
 * A window that starts at a local midnight starts with that day, wherever its
 * readings were taken: the scan reaches back for a reading whose own zone
 * files it there and leaves out one of the day before. Any other start is an
 * instant and stays one, and a part of the day keeps its own day start.
 */
function firstDayEdge(
  from: Date,
  timeZone: string,
  partOfDay: BpPartOfDay | undefined,
): { scanFrom: Date; edge: Prisma.Sql } {
  const day = userDayKey(from, timeZone);
  if (
    partOfDay ||
    startOfLocalDayKey(day, timeZone).getTime() !== from.getTime()
  ) {
    return { scanFrom: from, edge: Prisma.empty };
  }
  return {
    scanFrom: new Date(from.getTime() - READING_ZONE_SLACK_MS),
    edge: Prisma.sql`AND (
          m."measured_at" >= ${new Date(from.getTime() + READING_ZONE_SLACK_MS)}
          OR ${readingWallSql("m", timeZone)} >= ${day}::date
        )`,
  };
}

/** The shortest bucket of a live grain, in days (a month is at least 28). */
const GRAIN_MIN_DAYS: Record<Exclude<AggregateGrain, "raw">, number> = {
  daily: 1,
  weekly: 7,
  monthly: 28,
};

/** The live grain that matches a rollup tier's buckets. */
const TIER_GRAIN: Record<string, Exclude<AggregateGrain, "raw">> = {
  DAY: "daily",
  WEEK: "weekly",
  MONTH: "monthly",
};

/**
 * The tiered rollup rows, with the window's older history in front of them.
 *
 * Rollups are kept for the last five years (`ROLLUP_FOLD_WINDOW_MS`), so on
 * a record that goes back further the tier read starts where they start, and
 * the "All" range showed nothing before it: a weight history from 2015
 * charted from late 2021. The readings older than the first rollup day are
 * folded live, at the tier's grain, and lead the series. One indexed lookup
 * when there are none.
 */
async function withLiveHead(
  tiered: NonNullable<Awaited<ReturnType<typeof readTieredRollupSeries>>>,
  ctx: {
    userId: string;
    type: MeasurementType;
    from: Date;
    priorityJson: unknown;
    opts: { timeZone?: string };
  },
): Promise<DailySeriesRow[]> {
  const { userId, type, from, priorityJson } = ctx;
  const grain = TIER_GRAIN[tiered.granularity];
  // The first tier row's bucket holds the first rollup day; the head ends
  // where that bucket starts, so no reading is counted in both.
  const firstRowAt = new Date(tiered.rows[0]!.measuredAt);
  const headEnd = new Date(
    Math.min(tiered.firstDay.getTime(), firstRowAt.getTime() - 12 * 3_600_000),
  );
  if (!grain || headEnd <= from) return tiered.rows;
  const older = await prisma.measurement.findFirst({
    where: {
      userId,
      type,
      deletedAt: null,
      measuredAt: { gte: from, lt: headEnd },
    },
    select: { id: true },
  });
  if (!older) return tiered.rows;
  const timeZone = ctx.opts.timeZone ?? (await resolveUserTimezone(userId));
  const head = await readLiveBuckets({
    userId,
    type,
    from,
    to: new Date(headEnd.getTime() - 1),
    // Enough buckets for the whole head (the grain's default cap is sized
    // for a window, and the head of an "All" range can be years long).
    cap: Math.max(
      BUCKET_CAP[grain],
      Math.ceil(
        (headEnd.getTime() - from.getTime()) /
          (GRAIN_MIN_DAYS[grain] * 86_400_000),
      ) + 2,
    ),
    priorityJson,
    grain,
    timeZone,
  });
  annotate({
    meta: {
      tiered_series_live_head: head.length,
      type,
      granularity: tiered.granularity,
    },
  });
  return [...head, ...tiered.rows];
}

/** SQL `date_trunc` unit per aggregate grain (a closed map, never input). */
const TRUNC_UNIT: Record<Exclude<AggregateGrain, "raw">, string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};

/**
 * Live aggregate of the measurements table into buckets cut at the user's
 * own calendar boundaries.
 *
 * Each sample is converted to wall-clock time in `timeZone` before
 * truncation, so a bucket is the user's local day (or week / month), and the
 * returned `measuredAt` is the instant of that local midnight. The chart
 * labels a row by formatting `measuredAt` in the same zone, which lands on
 * the bucket's own day for every offset, including half-hour and negative
 * ones, and across a DST change.
 *
 * Per local day the overlapping sources collapse to the ladder-canonical one
 * (the same pick the rollup reader makes), and the days then fold into the
 * bucket: cumulative types SUM and every other type averages over every
 * reading of the canonical days. The result set is at most `cap` rows,
 * however dense the underlying stream: the fold runs in Postgres.
 *
 * `type` narrows to one type; `null` folds every type in the window (the
 * multi-type `GET /api/measurements?aggregate=` form).
 */
export async function readLiveBuckets(opts: {
  userId: string;
  type: MeasurementType | null;
  /** Kinds the multi-type form leaves out (bound as parameters). */
  excludeTypes?: readonly MeasurementType[];
  /** Leaves the stored readiness out (`COMPUTED_READINESS`). */
  withoutReadiness?: boolean;
  from: Date;
  to: Date;
  cap: number;
  priorityJson: unknown;
  grain: Exclude<AggregateGrain, "raw">;
  timeZone: string;
  /** Only the readings of this part of the day (`localClockSql`). */
  partOfDay?: BpPartOfDay;
  /** Only this source's readings (bound as a parameter). */
  sourceEq?: MeasurementSource;
  /** First day of a weekly bucket (#1809); the account's own when omitted. */
  weekStart?: IsoWeekday;
}): Promise<DailySeriesRow[]> {
  const { userId, type, from, to, cap, priorityJson, grain } = opts;
  // A zone Postgres does not know would 500 the read; the resolver already
  // validates stored zones, this guards a caller passing a raw string.
  const timeZone = isValidTimezone(opts.timeZone) ? opts.timeZone : "UTC";
  // `date_trunc` needs its unit as a literal; the unit comes from the closed
  // `TRUNC_UNIT` map keyed by the Zod-constrained grain, never from input.
  // A weekly bucket starts on the account's first day of the week (#1809):
  // `sqlWeekStart` splices a closed 1–7 shift, never input.
  const bucketStart = Prisma.raw(
    grain === "weekly"
      ? sqlWeekStart(
          "c.day",
          opts.weekStart ?? (await loadUserWeekStart(userId)),
        )
      : `date_trunc('${TRUNC_UNIT[grain]}', c.day)`,
  );
  // Cumulative types SUM per bucket, every other type averages. The type list
  // is the closed code constant, spliced as literals; `m."type"` is a GROUP BY
  // column, so choosing the aggregate per group is legal.
  const cumulativeList = [...CUMULATIVE_HK_TYPES].map((t) => `'${t}'`).join();
  const isCumulative = Prisma.raw(`c."type"::text IN (${cumulativeList})`);
  // Types whose day is the mean of its per-local-hour means (see
  // `day-statistic.ts`). Closed code constants, spliced as enum literals.
  const hourlyMeanList = Prisma.raw(
    [...HOURLY_MEAN_DAY_TYPES].map((t) => `'${t}'::measurement_type`).join(","),
  );
  const pickOrder = Prisma.raw(
    canonicalSourceOrderSql({
      priorityJson,
      alias: "p",
      value: "p.total",
    }),
  );
  // The day of an hourly-mean type: its hours' means, each hour weighed by the
  // active pulse day-mean method (`day-mean.ts`). Code-built SQL, no input.
  const dayOfHours = Prisma.raw(
    weightedHourMeanSql("h.hour_mean", hourWeightSql("h.n")),
  );
  const typeFilter = type
    ? Prisma.sql`AND m."type" = ${type}::measurement_type`
    : opts.excludeTypes && opts.excludeTypes.length > 0
      ? Prisma.sql`AND m."type" NOT IN (${Prisma.join(
          opts.excludeTypes.map((t) => Prisma.sql`${t}::measurement_type`),
        )})`
      : Prisma.empty;
  const sourceFilter = opts.sourceEq
    ? Prisma.sql`AND m."source" = ${opts.sourceEq}::measurement_source`
    : Prisma.empty;
  const clock = localClockSql(timeZone, opts.partOfDay);
  const { scanFrom, edge } = firstDayEdge(from, timeZone, opts.partOfDay);
  // measured_at is a UTC wall-clock timestamp: pin it to UTC, re-read it in
  // the user's zone and truncate there.
  //
  // The canonical source is chosen per local DAY, whatever the grain: each
  // source is folded per hour and then per day in hashed passes (a few rows
  // per day, however dense the stream), each day keeps its ladder-canonical
  // source, and only then are the days folded into the week or month. Picking the source per
  // week or month instead dropped every day the losing source carried, so a
  // month of manual readings plus one synced reading reported one day.
  // Folding first and picking second is the same result as collapsing the
  // raw rows first; it just never sorts more than one row per source per day.
  //
  // One chain of folds over one scan, no join. The hour means used to be a
  // second scan joined back to the per-source days before the pick; on a
  // measurements table without planner statistics (a new install, an import
  // under the autoanalyze threshold) that join ran as a nested loop that
  // re-ran the hour fold for every source day, and a ten-year read of every
  // type ran into the statement timeout.
  // `tests/integration/per-source-fold-parity.test.ts` holds the joined
  // statement as the reference.
  const buckets = await prisma.$queryRaw<
    Array<{
      type: string;
      bucket_start: Date;
      avg: number;
      cnt: number;
      min_value: number | null;
      max_value: number | null;
    }>
  >`
    -- Each source's readings fold per local hour, then the hours per local
    -- day. A day of a type with an activity-dependent sampling rate is the
    -- weighted mean of its local hours' means, not the mean of its readings:
    -- a workout hour holds hundreds of times as many readings as a resting
    -- one. NULL for every other type.
    WITH per_hour AS (
      SELECT
        m."type",
        m."source",
        date_trunc('day', ${clock.local}) AS day,
        date_trunc('hour', ${clock.local}) AS hr,
        SUM(m."value")::double precision AS total,
        COUNT(*) AS n,
        AVG(m."value") AS hour_mean,
        MIN(m."value") AS min_value,
        MAX(m."value") AS max_value
      FROM measurements m
      WHERE m."user_id" = ${userId}
        AND m."measured_at" >= ${scanFrom}
        AND m."measured_at" <= ${to}
        AND m."deleted_at" IS NULL
        ${edge}
        ${typeFilter}
        ${sourceFilter}
        ${withoutReadinessSql(opts.withoutReadiness)}
        ${clock.filter}
        AND ${oneExternalWriterPerHourSql({
          alias: "m",
          scope: Prisma.sql`m."user_id" = ${userId}
            AND m."measured_at" >= ${scanFrom}
            AND m."measured_at" <= ${to}
            ${typeFilter}
            ${sourceFilter}
            ${clock.filter}`,
          types: type ? [type] : null,
        })}
      GROUP BY m."type", m."source", 3, 4
    ),
    per_source AS (
      SELECT
        h."type",
        h."source",
        h.day,
        SUM(h.total)::double precision AS total,
        SUM(h.n)::int AS cnt,
        MIN(h.min_value) AS min_value,
        MAX(h.max_value) AS max_value,
        (CASE WHEN h."type" IN (${hourlyMeanList}) THEN ${dayOfHours} END)::double precision AS day_mean
      FROM per_hour h
      GROUP BY h."type", h."source", h.day
    ),
    canon AS (
      SELECT DISTINCT ON (p."type", p.day)
        p."type", p.day, p.total, p.cnt, p.min_value, p.max_value, p.day_mean
      FROM per_source p
      ORDER BY p."type", p.day, ${pickOrder}
    ),
    folded AS (
      SELECT
        c."type",
        ${bucketStart} AS d,
        (CASE
           WHEN ${isCumulative} THEN SUM(c.total)
           -- Hourly-mean types: every day once, so a window of days does not
           -- hand a workout day its thousands of readings as weight.
           WHEN COUNT(c.day_mean) = COUNT(*) THEN AVG(c.day_mean)
           ELSE SUM(c.total) / SUM(c.cnt)
         END)::double precision AS avg,
        SUM(c.cnt)::int AS cnt,
        MIN(c.min_value) AS min_value,
        MAX(c.max_value) AS max_value
      FROM canon c
      GROUP BY c."type", 2
    )
    SELECT
      f."type"::text AS type,
      f.d AT TIME ZONE ${timeZone} AS bucket_start,
      f.avg,
      f.cnt,
      f.min_value,
      f.max_value
    FROM folded f
    ORDER BY f.d ASC
    LIMIT ${cap}
  `;
  return buckets.map((b) => {
    const isSum = CUMULATIVE_HK_TYPES.has(b.type as MeasurementType);
    return {
      type: b.type,
      value: Number(b.avg),
      measuredAt: b.bucket_start.toISOString(),
      count: Number(b.cnt),
      // A SUM has no meaningful intra-day spread; the chart draws the band
      // for averaged types only.
      minValue: isSum || b.min_value === null ? undefined : Number(b.min_value),
      maxValue: isSum || b.max_value === null ? undefined : Number(b.max_value),
    };
  });
}
