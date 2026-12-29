/**
 * `GET /api/measurements` after its query has been validated: pick the list
 * mode the query asks for and answer it.
 *
 * The modes are tried in a fixed order: the per-night sleep list, the
 * cumulative day drill-down, the day-grouped cumulative list, the chart's
 * rollup series, a live aggregate, and the plain page. The route owns
 * authentication and the query refusal.
 */
import type { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { apiSuccess } from "@/lib/api-response";
import type { listMeasurementsSchema } from "@/lib/validations/measurement";
import {
  BUCKET_CAP,
  type AggregateGrain,
} from "@/lib/measurements/range-aggregation";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { localDayWindow } from "@/lib/tz/local-day";
import { shapeMeasurementNotes } from "@/lib/crypto/note-cipher";
import {
  APPLE_HEALTH_MIRROR_SELECT,
  APPLE_HEALTH_MIRROR_WHERE,
  withAppleHealthMirror,
} from "@/lib/measurements/apple-health-mirror";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import {
  readDailySeries,
  readLiveBuckets,
} from "@/lib/measurements/daily-series-read";
import { dayGroupedListResponse } from "@/lib/measurements/list/day-grouped";
import { sleepListResponse } from "@/lib/measurements/list/sleep-list";
import { measurementFilterWhere } from "@/lib/measurements/list/filter-where";
import { READING_ZONE_SLACK_MS } from "@/lib/tz/reading-zone";
import { readingWallSql } from "@/lib/tz/reading-zone-sql";
import { resolveStoredTimezone, resolveUserTimezone } from "@/lib/tz/resolver";
import {
  Prisma,
  type MeasurementSource,
  type MeasurementType,
} from "@/generated/prisma/client";
import type { BpPartOfDay } from "@/lib/analytics/bp-time-of-day";
import type { HiddenMeasurements } from "@/lib/sharing/acting-domains";

/**
 * The columns a measurement row answers with (`MeasurementResource`), plus
 * the sealed note `shapeMeasurementNotes` decrypts onto `notes` and drops.
 * Named column by column so a column added to the model reaches the wire
 * only when someone adds it here.
 */
const MEASUREMENT_WIRE_SELECT = {
  id: true,
  userId: true,
  type: true,
  value: true,
  valueMin: true,
  valueMax: true,
  unit: true,
  source: true,
  measuredAt: true,
  notes: true,
  notesEncrypted: true,
  externalId: true,
  externalSourceVersion: true,
  aggregationProvenance: true,
  glucoseContext: true,
  sleepStage: true,
  rhythmClassification: true,
  deviceType: true,
  recordingMethod: true,
  timeZone: true,
  syncVersion: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  // Resolved onto `appleHealthMirror` and dropped by `withAppleHealthMirror`.
  ingestToken: APPLE_HEALTH_MIRROR_SELECT.ingestToken,
} as const satisfies Prisma.MeasurementSelect;

/** One row as it is answered: the note readable, the write-back resolved. */
function wireRow<
  T extends Parameters<typeof shapeMeasurementNotes>[0] &
    Parameters<typeof withAppleHealthMirror>[0],
>(row: T) {
  return withAppleHealthMirror(shapeMeasurementNotes(row));
}

type ListQuery = z.output<typeof listMeasurementsSchema>;
type ListUser = { id: string; timezone: string | null };

/**
 * `hidden` is what the caller's grant does not open
 * (`actingHiddenMeasurements`); nothing for the owner. A query for a hidden
 * kind is answered here, before any mode runs, and the two modes that read
 * without a type leave those kinds out. The stored readiness shares its kind
 * with a device's recovery, so every mode that can serve that kind leaves it
 * out itself.
 *
 * `heldTypes` is a second, unrelated set: the kinds the calling app cannot
 * name (`heldMeasurementTypes`). They too stay out of the modes that read
 * without a type, but they are no secret: a query for one of them is answered.
 */
export async function measurementListResponse(
  user: ListUser,
  query: ListQuery,
  hidden: HiddenMeasurements,
  heldTypes: readonly MeasurementType[] = [],
): Promise<Response> {
  const { type, from, to, limit, offset, sortDir, groupBy, dayKey } = query;
  const { aggregate, source, sourceEq, partOfDay } = query;

  if (type && hidden.types.includes(type)) return emptyListResponse(query);
  // What the modes over every kind leave out.
  const leftOut = { ...hidden, types: [...hidden.types, ...heldTypes] };

  // Sleep is read row-per-STAGE (≈5 rows/night × source-count), not a spot
  // sample and not a cumulative day-sum. A plain list query for
  // SLEEP_DURATION would leak every stage segment as its own "value" — the
  // "many small numbers that stand for themselves" complaint. Route it
  // through the canonical per-night aggregation (the same helper the chart
  // series + dashboard tile use) so a sleep list returns one row per night
  // carrying the night's TIME ASLEEP, with a `dayKey` drill-down to that
  // night's stage segments. Storage is untouched; only the display
  // collapses. Runs ahead of the cumulative branches because sleep is in
  // neither CUMULATIVE_HK_TYPES nor the spot-sample set.
  if (type === "SLEEP_DURATION") {
    return sleepListResponse(user, {
      from,
      to,
      limit,
      offset,
      sortDir,
      dayKey,
    });
  }

  // List-view drill-down to per-sample rows for a single calendar day in the
  // user's IANA timezone. Gated to cumulative HK types — the spot-sample
  // types render one-row-per-event already and have nothing to drill into.
  if (dayKey && type && CUMULATIVE_HK_TYPES.has(type as MeasurementType)) {
    return drillDownResponse(user, type as MeasurementType, query);
  }

  // Collapsed "one row per day" mode for cumulative types. The list page
  // renders the day's SUM as a single synthesised row with a `sampleCount`
  // chevron that drills back into the per-sample rows via the `dayKey=…`
  // branch above. `limit` / `offset` page over DAYS, not raw rows (#1245).
  if (
    groupBy === "day" &&
    type &&
    CUMULATIVE_HK_TYPES.has(type as MeasurementType)
  ) {
    return dayGroupedListResponse(user, {
      type: type as MeasurementType,
      limit,
      offset,
      sortDir,
      sourceEq,
      from,
      to,
    });
  }

  // Server-side aggregation. Gated on an explicit `aggregate` param so the
  // iOS contract (raw `MeasurementWireDTO` shape on `GET /api/measurements`)
  // is byte-stable for any caller that omits the query parameter. The
  // chart-data client opts in; iOS does not.
  //
  // `take` does not apply BEFORE bucketising. The aggregation runs in
  // Postgres via `date_trunc`, the bucket cap is applied AFTER, so a 1-year
  // `aggregate=daily` window walks every row in the window and returns up to
  // 365 buckets per type instead of truncating to the first N raw rows.
  //
  // "All time" range semantics. When the chart's "All" tab is active, the
  // client passes `from` = the user's earliest measurement (or a sentinel
  // like 1970-01-01) plus `to` = now plus `aggregate=monthly` (or `weekly`
  // when full history < 2 years). The response is bounded by the
  // `BUCKET_CAP` ceiling per grain (monthly: 24, weekly: 105, daily: 365) so
  // a multi-decade account never paints an unbounded series.
  //
  // `source=rollup` + `aggregate=daily` — the chart's series read. Windows up
  // to the DAY cap fold live into the user's local days (#1026); wider
  // windows step up to the WEEK / MONTH / YEAR rollup tier. `type` is
  // mandatory so the response mirrors the per-type ask the chart makes.
  if (source === "rollup" && aggregate === "daily" && type && from && to) {
    const series = await rollupSeriesResponse(
      user.id,
      type as MeasurementType,
      { from, to, limit, partOfDay, sourceEq, hidden },
    );
    if (series) return series;
    // An empty result means the window genuinely holds no rows. Fall
    // through to the shared live aggregate branch below to keep the
    // response shape identical for the truly-empty case. A narrowed read
    // never falls through: the live branch knows no part of the day, and
    // would answer an empty morning with the whole day.
  }

  if (aggregate && aggregate !== "raw" && from && to) {
    return liveAggregateResponse(user.id, query, aggregate, {
      from,
      to,
      hidden: leftOut,
    });
  }

  return plainPageResponse(user.id, query, leftOut);
}

/** The answer for a kind with no rows, whatever mode the query asked for. */
function emptyListResponse(query: ListQuery): Response {
  const { limit, offset, aggregate, groupBy, dayKey } = query;
  annotate({ action: { name: "measurement.list" }, meta: { total: 0 } });
  return apiSuccess({
    measurements: [],
    meta: {
      total: 0,
      limit,
      offset,
      ...(aggregate && aggregate !== "raw" && { aggregate }),
      ...(groupBy && { groupBy }),
      ...(dayKey && { dayKey }),
    },
  });
}

async function drillDownResponse(
  user: ListUser,
  type: MeasurementType,
  query: ListQuery,
): Promise<Response> {
  const { limit, sortDir } = query;
  const dayKey = query.dayKey as string;
  // The same zone the day-grouped list cuts its days in, so a row's
  // drill-down opens exactly the day the row summed.
  const tz = await resolveStoredTimezone(user.timezone);
  // Resolve `[dayStart, dayEnd)` for the requested calendar day in the
  // user's local zone. `localDayWindow` honours DST: the earlier shape
  // (`canonicalDailyTimestamp ± 12 h`) silently leaked or hid one hour of
  // samples on spring-forward (23-h day) and fall-back (25-h day) by always
  // spanning exactly 24 h. Works for every IANA offset including
  // sub-half-hour zones (Asia/Kathmandu UTC+5:45, Pacific/Chatham UTC+12:45).
  const { dayStart, dayEnd } = localDayWindow(dayKey, tz);
  // A reading that carries its own zone belongs to the day there, as the
  // row's sum files it; the window is widened so such a reading is found.
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT m."id"
    FROM measurements m
    WHERE m."user_id" = ${user.id}
      AND m."type" = ${type}::measurement_type
      AND m."deleted_at" IS NULL
      AND m."measured_at" >= ${new Date(dayStart.getTime() - READING_ZONE_SLACK_MS)}
      AND m."measured_at" < ${new Date(dayEnd.getTime() + READING_ZONE_SLACK_MS)}
      AND to_char(${readingWallSql("m", tz)}, 'YYYY-MM-DD') = ${dayKey}
    ORDER BY m."measured_at" ${sortDir === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`},
      m."id" ${sortDir === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`}
    LIMIT ${limit}
  `;
  // dense-take: a list page of the requested size, not a fold; the validator bounds it.
  const samples = await prisma.measurement.findMany({
    where: { userId: user.id, id: { in: ids.map((row) => row.id) } },
    // Same tiebreaker as the paged list. This one slices in memory rather
    // than with `skip`, so there is no page drift to prevent — but two
    // identical requests would still be free to render a tied block in
    // different orders, and a drill-down that reshuffles on refresh reads
    // as data changing.
    orderBy: [{ measuredAt: sortDir }, { id: sortDir }],
    // The 1000-row cap lives on the validator (a refine on `(limit, dayKey)`
    // returning 422 when a caller asks for more). `limit` is read straight
    // through because the validator has already clamped it.
    take: limit,
    select: MEASUREMENT_WIRE_SELECT,
  });
  annotate({
    action: { name: "measurement.list" },
    meta: { total: samples.length, type, dayKey, mode: "drill-down" },
  });
  return apiSuccess({
    // The same row shape as the plain page: the note decrypted onto `notes`,
    // the ciphertext never on the wire.
    measurements: samples.map(wireRow),
    meta: { total: samples.length, limit, offset: 0, dayKey },
  });
}

/**
 * The chart's daily series, or null when the window holds no rows. A series
 * narrowed to a part of the day answers even when empty.
 */
async function rollupSeriesResponse(
  userId: string,
  type: MeasurementType,
  window: {
    from: Date;
    to: Date;
    limit: number;
    partOfDay?: BpPartOfDay;
    sourceEq?: MeasurementSource;
    hidden: HiddenMeasurements;
  },
): Promise<Response | null> {
  const { from, to, limit, partOfDay, sourceEq, hidden } = window;
  // Shared with the batched series endpoint, so both read the same rows.
  const cap = Math.min(limit, BUCKET_CAP.daily);
  const priorityJson = await loadUserSourcePriority(userId);
  const measurements = await readDailySeries({
    userId,
    type,
    from,
    to,
    limit,
    priorityJson,
    partOfDay,
    sourceEq,
    withoutReadiness: hidden.readiness,
  });
  // A narrowed read answers even when empty: the live branch below knows
  // neither a part of the day nor a source.
  if (measurements.length === 0 && !partOfDay && !sourceEq) return null;
  return apiSuccess({
    measurements,
    meta: {
      total: measurements.length,
      limit: cap,
      offset: 0,
      aggregate: "daily",
      ...(partOfDay && { partOfDay }),
    },
  });
}

async function liveAggregateResponse(
  userId: string,
  query: ListQuery,
  aggregate: Exclude<AggregateGrain, "raw">,
  window: { from: Date; to: Date; hidden: HiddenMeasurements },
): Promise<Response> {
  const { type, limit } = query;
  const grain: Exclude<AggregateGrain, "raw"> = aggregate;
  const cap = Math.min(limit, BUCKET_CAP[grain]);
  // Buckets are cut at the user's own calendar boundaries (#1026), the
  // same day the raw list and the chart's short range use. Cumulative
  // types SUM per bucket, every other type averages; overlapping sources
  // collapse to the ladder-canonical one first.
  const priorityJson = await loadUserSourcePriority(userId);
  const measurements = await readLiveBuckets({
    userId,
    type: (type as MeasurementType | undefined) ?? null,
    excludeTypes: window.hidden.types,
    withoutReadiness: window.hidden.readiness,
    from: window.from,
    to: window.to,
    cap,
    priorityJson,
    grain,
    timeZone: await resolveUserTimezone(userId),
  });
  annotate({
    action: { name: "measurement.list" },
    meta: { total: measurements.length, type, aggregate: grain },
  });
  return apiSuccess({
    measurements,
    meta: {
      total: measurements.length,
      limit: cap,
      offset: 0,
      aggregate: grain,
    },
  });
}

async function plainPageResponse(
  userId: string,
  query: ListQuery,
  hidden: HiddenMeasurements,
): Promise<Response> {
  const { type, from, to, limit, offset, sortBy, sortDir } = query;
  const { sourceEq, valueMin, valueMax, appleHealthMirror } = query;
  const where = {
    ...measurementFilterWhere(userId, {
      type: type as MeasurementType | undefined,
      hidden,
      sourceEq,
      from,
      to,
      valueMin,
      valueMax,
    }),
    // The rows the app mirrors into Apple Health, by the same rule the
    // field is resolved with (`apple-health-mirror.ts`).
    ...(appleHealthMirror === "true" && { AND: [APPLE_HEALTH_MIRROR_WHERE] }),
  };

  const [measurements, total] = await Promise.all([
    // dense-take: a list page of the requested size; `total` counts every row.
    prisma.measurement.findMany({
      where,
      // `{ id: sortDir }` is the tiebreaker, not decoration. `measuredAt`
      // is not unique here and ties are the normal case. Only the exact
      // tuple `(userId, type, measuredAt, source, sleepStage)` is unique,
      // so a tie survives across `type` (the `stats:<id>:YYYY-MM-DD`
      // daily-rollup convention puts every daily total at one instant),
      // across `source` (two writers landing on the same instant) and
      // across `sleepStage`. Without a unique secondary key Postgres is
      // free to order the tied block differently between the query for page
      // N and the query for page N+1, so a client paging its own history
      // silently gets one row twice and never gets another.
      orderBy: [{ [sortBy]: sortDir }, { id: sortDir }],
      take: limit,
      skip: offset,
      // Named columns, so a column added to the model (a token link) reaches
      // the wire only through this select.
      select: MEASUREMENT_WIRE_SELECT,
    }),
    prisma.measurement.count({ where }),
  ]);

  annotate({ action: { name: "measurement.list" }, meta: { total, type } });

  return apiSuccess({
    // Decrypt `notesEncrypted` onto `notes` and strip the ciphertext before
    // it leaves the server (iOS MeasurementWireDTO contract).
    measurements: measurements.map(wireRow),
    meta: { total, limit, offset },
  });
}
