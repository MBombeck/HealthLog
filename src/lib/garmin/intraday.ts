/**
 * Garmin readings through the day: heart rate (`dailyHeartRate`), SpO2
 * (`spo2acclimation`) and the overnight HRV readings (`hrv/{date}`), one
 * request per resource and day.
 *
 * What lands where:
 *
 *   heart rate   every reading, two minutes apart        → PULSE
 *   SpO2         the single readings when Garmin sends    → OXYGEN_SATURATION
 *                them, else the hourly averages
 *   HRV          each reading of the night (RMSSD)       → HRV_RMSSD
 *
 * The day's summaries stay what they were: resting heart rate, the night's
 * average SpO2 and the night's HRV average keep their own rows
 * (`./map.ts`), and the workout curves come from the activity files.
 *
 * Shapes. The rows are arrays whose columns a descriptor list names, and the
 * timestamps in them are epoch milliseconds; both are read through the
 * descriptors, with the order seen in real answers as the fallback. Two
 * things the answers do that the document does not say: `spO2SingleValues`
 * can be null on a day whose hourly averages are filled, so the averages are
 * read whenever there are no single values; and a night's HRV readings cross
 * midnight in local time while the answer is filed under the wake day, so a
 * reading's instant is its GMT time, never the requested day, and the local
 * day it falls on follows from that instant like any other reading's. The
 * monitoring-environment column of the SpO2 answer is the altitude level the
 * watch adjusts for, not an oxygen reading, and is not stored.
 *
 * A reading outside the window the answer itself names (`startTimestampGMT`
 * to `endTimestampGMT`) is dropped: a timestamp in another unit would
 * otherwise land years away.
 *
 * Writes are set-based and first-write-wins, like the other dense provider
 * streams: each reading is keyed on its own instant
 * (`intraday:<resource>:<epoch ms>`), so a re-read of an overlapping range
 * inserts nothing, and `INSERT … ON CONFLICT DO NOTHING` runs under the
 * account's measurement lock. Readings of an hour the dense fold has already
 * taken are not written again (`withoutFoldedSamples`). The `intraday:`
 * prefix is what the fold reads as a Garmin sample
 * (`DENSE_INTRADAY_SAMPLE_PREFIX`).
 */
import { prisma } from "@/lib/db";
import type { MeasurementType } from "@/generated/prisma/client";
import { annotate } from "@/lib/logging/context";
import { dropImplausibleMeasurements } from "@/lib/measurements/plausibility-gate";
import { withoutFoldedSamples } from "@/lib/measurements/folded-window";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import { DENSE_INTRADAY_SAMPLE_PREFIX } from "@/lib/measurements/dense-intraday-sources";
import { lockMeasurementUser } from "@/lib/measurements/reconcile-external-measurement";
import { afterProviderWrite } from "@/lib/integrations/sync-kit/after-write";
import { collapseToTypeDayKeys } from "@/lib/rollups/measurement-rollups";
import { shiftDateKey } from "@/lib/tz/format";

import { GARMIN_PATHS, type GarminSession } from "./client";
import { parseGarminInstant, type GarminMappedMeasurement } from "./map";
import type {
  GarminDailyHeartRate,
  GarminHrvDay,
  GarminInstant,
  GarminSpo2Day,
} from "./wire-types";

export const GARMIN_INTRADAY_RESOURCES = [
  "heartRate",
  "spo2",
  "hrvReadings",
] as const;

export type GarminIntradayResource = (typeof GARMIN_INTRADAY_RESOURCES)[number];

/** The sample prefix the dense fold reads for Garmin. */
export const GARMIN_INTRADAY_PREFIX = DENSE_INTRADAY_SAMPLE_PREFIX.GARMIN!;

const ID_TAG: Record<GarminIntradayResource, string> = {
  heartRate: "hr",
  spo2: "spo2",
  hrvReadings: "hrv",
};

/** The stable key of one reading: its resource and its instant. */
export function garminIntradayExternalId(
  resource: GarminIntradayResource,
  at: Date,
): string {
  return `${GARMIN_INTRADAY_PREFIX}${ID_TAG[resource]}:${at.getTime()}`;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_MS = 3_600_000;
/** Slack on the answer's own window, for a reading stamped on its edge. */
export const EDGE_SLACK_MS = 60_000;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A row timestamp: epoch ms as Garmin sends it, or a GMT string. */
function rowInstant(value: unknown): Date | null {
  if (typeof value === "number" || typeof value === "string") {
    return parseGarminInstant(value);
  }
  return null;
}

/**
 * The span readings of `day` may fall in: the answer's own GMT window when it
 * names one, else a wide band around the day (a night reaches into the day
 * before). Inclusive at both ends, with a minute of slack.
 */
function windowOf(
  day: string,
  start: GarminInstant,
  end: GarminInstant,
): { from: number; to: number } {
  const s = parseGarminInstant(start);
  const e = parseGarminInstant(end);
  if (s && e && e.getTime() > s.getTime()) {
    return {
      from: s.getTime() - EDGE_SLACK_MS,
      to: e.getTime() + EDGE_SLACK_MS,
    };
  }
  const noon = Date.parse(`${day}T12:00:00Z`);
  return { from: noon - 48 * HOUR_MS, to: noon + 36 * HOUR_MS };
}

/** The column holding `key`, from a descriptor list, else `fallback`. */
function columnOf<T>(
  descriptors: readonly (T | null)[] | null | undefined,
  read: (d: T) => { index: unknown; key: unknown },
  key: string,
  fallback: number,
): number {
  for (const d of descriptors ?? []) {
    if (!d) continue;
    const { index, key: k } = read(d);
    if (k === key && typeof index === "number" && Number.isInteger(index)) {
      return index;
    }
  }
  return fallback;
}

function reading(
  resource: GarminIntradayResource,
  type: string,
  unit: string,
  at: Date,
  value: number,
): GarminMappedMeasurement {
  return {
    type,
    value,
    unit,
    measuredAt: at,
    externalId: garminIntradayExternalId(resource, at),
    deviceType: "watch",
  };
}

/** Keep one reading per instant (the first), in time order. */
function oncePerInstant(
  rows: GarminMappedMeasurement[],
): GarminMappedMeasurement[] {
  const seen = new Set<string>();
  const out: GarminMappedMeasurement[] = [];
  for (const row of rows) {
    if (seen.has(row.externalId)) continue;
    seen.add(row.externalId);
    out.push(row);
  }
  return out.sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
}

/** One day of `dailyHeartRate` → PULSE readings. */
export function mapGarminHeartRateDay(
  body: GarminDailyHeartRate | null,
  day: string,
): GarminMappedMeasurement[] {
  if (!body || !DAY_KEY.test(day)) return [];
  const tsCol = columnOf(
    body.heartRateValueDescriptors,
    (d) => ({ index: d.index, key: d.key }),
    "timestamp",
    0,
  );
  const hrCol = columnOf(
    body.heartRateValueDescriptors,
    (d) => ({ index: d.index, key: d.key }),
    "heartrate",
    1,
  );
  const { from, to } = windowOf(
    day,
    body.startTimestampGMT,
    body.endTimestampGMT,
  );
  const out: GarminMappedMeasurement[] = [];
  for (const row of body.heartRateValues ?? []) {
    if (!Array.isArray(row)) continue;
    const at = rowInstant(row[tsCol]);
    const bpm = num(row[hrCol]);
    if (!at || bpm === null || bpm <= 0) continue;
    const t = at.getTime();
    if (t < from || t > to) continue;
    out.push(reading("heartRate", "PULSE", "bpm", at, Math.round(bpm)));
  }
  return oncePerInstant(out);
}

/**
 * One day of `spo2acclimation` → SpO2 readings: the single readings when the
 * answer carries any, else the hourly averages (stamped on their hour, as
 * Garmin stamps them). A reading the watch marks as not plottable is left
 * out, as Garmin Connect leaves it out of its chart.
 */
export function mapGarminSpo2Day(
  body: GarminSpo2Day | null,
  day: string,
): GarminMappedMeasurement[] {
  if (!body || !DAY_KEY.test(day)) return [];
  const { from, to } = windowOf(
    day,
    body.startTimestampGMT,
    body.endTimestampGMT,
  );
  const out: GarminMappedMeasurement[] = [];
  const push = (atRaw: unknown, valueRaw: unknown) => {
    const at = rowInstant(atRaw);
    const value = num(valueRaw);
    if (!at || value === null || value <= 0 || value > 100) return;
    const t = at.getTime();
    if (t < from || t > to) return;
    out.push(reading("spo2", "OXYGEN_SATURATION", "%", at, value));
  };

  const singles = (body.spO2SingleValues ?? []).filter(Array.isArray);
  if (singles.length > 0) {
    const read = (d: {
      spo2ValueDescriptorIndex?: number | null;
      spo2ValueDescriptorKey?: string | null;
    }) => ({
      index: d.spo2ValueDescriptorIndex,
      key: d.spo2ValueDescriptorKey,
    });
    const list = body.spO2SingleValuesDescriptorList;
    const tsCol = columnOf(list, read, "timestamp", 0);
    const valueCol = columnOf(list, read, "spo2Reading", 1);
    const plottableCol = columnOf(list, read, "singleReadingPlottable", 2);
    for (const row of singles) {
      if (row[plottableCol] === false) continue;
      push(row[tsCol], row[valueCol]);
    }
    return oncePerInstant(out);
  }

  const read = (d: {
    spo2ValueDescIndex?: number | null;
    spo2ValueDescKey?: string | null;
  }) => ({ index: d.spo2ValueDescIndex, key: d.spo2ValueDescKey });
  const list = body.spO2HourlyAveragesDescriptorList;
  const tsCol = columnOf(list, read, "timestamp", 0);
  const levelCol = columnOf(list, read, "spo2Level", 1);
  for (const row of body.spO2HourlyAverages ?? []) {
    if (!Array.isArray(row)) continue;
    push(row[tsCol], row[levelCol]);
  }
  return oncePerInstant(out);
}

/**
 * The instant of an HRV reading: its GMT time. Without one, the local time
 * shifted by the offset the answer's own window shows (local minus GMT).
 */
function hrvInstant(
  r: { readingTimeGMT?: GarminInstant; readingTimeLocal?: string | null },
  body: GarminHrvDay,
): Date | null {
  const gmt = parseGarminInstant(r.readingTimeGMT);
  if (gmt) return gmt;
  const local = parseGarminInstant(r.readingTimeLocal);
  const startLocal = parseGarminInstant(body.startTimestampLocal);
  const startGmt = parseGarminInstant(body.startTimestampGMT);
  if (!local || !startLocal || !startGmt) return null;
  return new Date(
    local.getTime() - (startLocal.getTime() - startGmt.getTime()),
  );
}

/** One night of `hrv/{date}` → HRV_RMSSD readings. */
export function mapGarminHrvDay(
  body: GarminHrvDay | null,
  day: string,
): GarminMappedMeasurement[] {
  if (!body || !DAY_KEY.test(day)) return [];
  const { from, to } = windowOf(
    day,
    body.startTimestampGMT,
    body.endTimestampGMT,
  );
  const out: GarminMappedMeasurement[] = [];
  for (const r of body.hrvReadings ?? []) {
    if (!r) continue;
    const value = num(r.hrvValue);
    const at = hrvInstant(r, body);
    if (!at || value === null || value <= 0) continue;
    const t = at.getTime();
    if (t < from || t > to) continue;
    out.push(reading("hrvReadings", "HRV_RMSSD", "ms", at, value));
  }
  return oncePerInstant(out);
}

/** Read and map one day of one resource. */
export async function readGarminIntradayDay(
  session: GarminSession,
  resource: GarminIntradayResource,
  day: string,
): Promise<GarminMappedMeasurement[]> {
  switch (resource) {
    case "heartRate":
      return mapGarminHeartRateDay(
        await session.get<GarminDailyHeartRate>(
          "dailyHeartRate",
          GARMIN_PATHS.dailyHeartRate,
          { date: day },
        ),
        day,
      );
    case "spo2":
      return mapGarminSpo2Day(
        await session.get<GarminSpo2Day>(
          "spo2Day",
          `${GARMIN_PATHS.spo2Day}/${day}`,
        ),
        day,
      );
    case "hrvReadings":
      return mapGarminHrvDay(
        await session.get<GarminHrvDay>(
          "hrvDay",
          `${GARMIN_PATHS.hrvDay}/${day}`,
        ),
        day,
      );
  }
}

/** Rows per insert statement; each binds nine parameters. */
const GARMIN_INTRADAY_WRITE_CHUNK = 500;

/**
 * Write intraday readings, set-based and first-write-wins. Returns how many
 * rows were inserted; a reading already held (the same resource and instant,
 * or a row on the same instant of the same type) inserts nothing.
 */
export async function writeGarminIntraday(
  userId: string,
  readings: readonly GarminMappedMeasurement[],
  opts: { emitArrivals?: boolean } = {},
): Promise<number> {
  if (readings.length === 0) return 0;
  const plausible = dropImplausibleMeasurements("garmin", readings, (r) => ({
    type: r.type,
    value: r.value,
  }));
  // A metric the person switched off for Garmin, or a range they ignore, is
  // dropped before anything is stored (`sync-exclusions/filter.ts`).
  const { kept: allowed } = await withoutExcludedReadings(
    prisma,
    plausible,
    (r) => ({
      userId,
      source: "GARMIN",
      type: r.type as MeasurementType,
      measuredAt: r.measuredAt,
    }),
  );
  // A reading of an hour the fold already took was deleted with the fold,
  // so the conflict clause would not stop it.
  const { kept } = await withoutFoldedSamples(
    prisma,
    userId,
    "GARMIN",
    allowed,
  );
  const inserted: Array<{
    id: string;
    type: MeasurementType;
    measuredAt: Date;
  }> = [];
  for (let i = 0; i < kept.length; i += GARMIN_INTRADAY_WRITE_CHUNK) {
    const chunk = kept.slice(i, i + GARMIN_INTRADAY_WRITE_CHUNK);
    const rows = await prisma.$transaction(async (tx) => {
      // The reconciler's per-account lock, so a summary write of the same
      // account and this insert serialise like two reconcilers.
      await lockMeasurementUser(tx, userId);
      return tx.measurement.createManyAndReturn({
        data: chunk.map((r) => ({
          userId,
          type: r.type as MeasurementType,
          source: "GARMIN" as const,
          value: r.value,
          unit: r.unit,
          measuredAt: r.measuredAt,
          externalId: r.externalId,
          deviceType: r.deviceType ?? null,
        })),
        skipDuplicates: true,
        select: { id: true, type: true, measuredAt: true },
      });
    });
    inserted.push(...rows);
  }
  if (inserted.length > 0) {
    await afterProviderWrite({
      userId,
      provider: "garmin",
      touched: collapseToTypeDayKeys(inserted),
      ...(opts.emitArrivals !== false
        ? { arrivals: { rows: inserted, source: "garmin" } }
        : {}),
    });
  }
  annotate({
    meta: {
      "garmin.intraday.write": {
        read: readings.length,
        kept: kept.length,
        inserted: inserted.length,
      },
    },
  });
  return inserted.length;
}

/** The fewest days the hourly sync reads: yesterday and today. */
const GARMIN_INTRADAY_SYNC_MIN_DAYS = 2;
/** The most: a longer gap is the backfill's. */
const GARMIN_INTRADAY_SYNC_MAX_DAYS = 7;

/**
 * The days the hourly sync reads intraday data for, newest first: back to
 * the day of the newest heart-rate reading held (a watch that has not synced
 * for a few days catches up), at least yesterday and today, at most a week.
 * Garmin files a day under the watch's local date; the overlap of a day
 * covers a profile zone that differs from it.
 */
export async function resolveGarminIntradayDays(
  userId: string,
  today: string,
  newestDay: (at: Date) => string,
): Promise<string[]> {
  const newest = await prisma.measurement.findFirst({
    where: {
      userId,
      source: "GARMIN",
      type: "PULSE",
      deletedAt: null,
      externalId: { startsWith: GARMIN_INTRADAY_PREFIX },
    },
    orderBy: { measuredAt: "desc" },
    select: { measuredAt: true },
  });
  let count = GARMIN_INTRADAY_SYNC_MIN_DAYS;
  if (newest) {
    const from = newestDay(newest.measuredAt);
    while (
      count < GARMIN_INTRADAY_SYNC_MAX_DAYS &&
      shiftDateKey(today, -(count - 1)) > from
    ) {
      count += 1;
    }
  }
  return Array.from({ length: count }, (_, i) => shiftDateKey(today, -i));
}
