/**
 * The raw readings a per-metric status snapshot reads: the latest 365, and
 * never less than the last 30 days.
 *
 * The snapshots used to read `take: 365` rows. For a type read a few times a
 * day that reaches back months; for a dense stream (a watch's pulse every
 * few minutes, hourly folds of an imported history) it reached back hours,
 * and the "last 30 days" figures built on it (in-target share, the latest day
 * against the one before) were computed over a sliver of one day. When the
 * latest 365 readings do not reach back 30 days, the last 30 days are read by
 * time instead: as rows while they number at most {@link DENSE_READ_CAP},
 * and folded to one reading per local hour in Postgres beyond it
 * (`readHourCells`). A watch writing a reading every few seconds holds a
 * million rows in 30 days; the capped row read this replaces returned the
 * newest 60 000 of them, under two days, and every 30-day figure was built
 * on those. The two sides of the cap weigh differently: up to it every
 * reading counts once, beyond it every local hour does, so a 30-day figure of
 * a stream just over the cap can move against the same stream just under it.
 * The longer tail of every snapshot comes from the rollup tier, not from
 * here.
 *
 * Every read keeps, per local day, the readings of the day's first source on
 * the person's ladder (`pickCanonicalSourceRows`, the pick the metric page
 * makes). The snapshots fold these readings into days, and a day that holds
 * a watch's and a phone app's readings of one metric is two estimates of one
 * value, not one estimate weighed by whichever wrote more often. A type
 * without a ladder has one producer per day and passes through. The cut that
 * decides between the latest readings and the 30-day window is taken on
 * every source's readings, before the pick, so it does not move with the
 * ladder.
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { pickCanonicalSourceRows } from "@/lib/analytics/source-priority";
import { isSourceRankedType } from "@/lib/analytics/source-rank-sql";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isCumulativeDaySumType } from "@/lib/measurements/cumulative-day-sum";
import {
  countReadingsUpTo,
  readHourCells,
} from "@/lib/measurements/dense-bucket-read";
import {
  keepOneExternalWriterPerHour,
  metricKeyForType,
} from "@/lib/measurements/cumulative-day-sum";
import { readNewestRowsPerType } from "@/lib/measurements/newest-per-type";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { readingDayKeyIn } from "@/lib/tz/reading-zone";

export const RECENT_READINGS = 365;
export const RECENT_MIN_DAYS = 30;
/** Raw rows a reader holds before it reads hour cells instead. */
export const DENSE_READ_CAP = 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RecentReading {
  value: number;
  measuredAt: Date;
}

/** A reading as read, with what the source pick needs. */
interface SourcedReading extends RecentReading {
  source: MeasurementSource;
  deviceType: string | null;
  ingestTokenId: string | null;
  externalId: string | null;
  /** Absent on an hour cell, whose hour is already the profile zone's. */
  timeZone?: string | null;
}

const SOURCED_SELECT = {
  value: true,
  measuredAt: true,
  timeZone: true,
  source: true,
  deviceType: true,
  ingestTokenId: true,
  externalId: true,
} as const;

/**
 * `rows` (oldest first) narrowed to each local day's canonical source, as
 * plain readings. A type without a ladder passes through.
 */
async function pickDaySource(
  userId: string,
  type: MeasurementType,
  timeZone: string,
  rows: readonly SourcedReading[],
): Promise<RecentReading[]> {
  const metricKey = metricKeyForType(type);
  const kept =
    metricKey === null || !isSourceRankedType(type) || rows.length === 0
      ? // No ladder: every source counts, one EXTERNAL token an hour (#1940).
        keepOneExternalWriterPerHour(
          rows.map((r) => ({ ...r, type })),
          readingDayKeyIn(timeZone),
        )
      : pickCanonicalSourceRows(
          rows.map((r) => ({ ...r, type })),
          metricKey,
          await loadUserSourcePriority(userId),
          readingDayKeyIn(timeZone),
        ).canonicalRows;
  // The picker keeps a day's rows together; the readings stay oldest first.
  return kept
    .map((r) => ({ value: r.value, measuredAt: r.measuredAt }))
    .sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
}

/** Oldest first. */
export async function readRecentReadings(
  userId: string,
  type: MeasurementType,
  timeZone: string,
  now: Date = new Date(),
): Promise<RecentReading[]> {
  // dense-take: the newest 365 only; when they span under 30 days the 30-day window is read by time below.
  const latest = await prisma.measurement.findMany({
    where: { userId, type, deletedAt: null },
    orderBy: [{ measuredAt: "desc" }, { id: "desc" }],
    take: RECENT_READINGS,
    select: SOURCED_SELECT,
  });
  const since = new Date(now.getTime() - RECENT_MIN_DAYS * DAY_MS);
  const oldest = latest.at(-1);
  if (
    latest.length < RECENT_READINGS ||
    !oldest ||
    oldest.measuredAt <= since
  ) {
    return pickDaySource(userId, type, timeZone, latest.reverse());
  }
  return pickDaySource(
    userId,
    type,
    timeZone,
    await readWindowReadings(userId, type, since, timeZone),
  );
}

/**
 * Every reading of the window, oldest first, with its source: the rows
 * themselves while they fit under {@link DENSE_READ_CAP}, one reading per
 * local hour, source and device type beyond it.
 */
async function readWindowReadings(
  userId: string,
  type: MeasurementType,
  since: Date,
  timeZone: string,
): Promise<SourcedReading[]> {
  const count = await countReadingsUpTo({
    userId,
    type,
    since,
    cap: DENSE_READ_CAP,
  });
  if (count <= DENSE_READ_CAP) {
    return prisma.measurement.findMany({
      where: { userId, type, deletedAt: null, measuredAt: { gte: since } },
      orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
      select: SOURCED_SELECT,
    });
  }
  annotate({
    action: { name: "insights.recent-readings.hour-cells" },
    meta: { type, cap: DENSE_READ_CAP },
  });
  const cells = await readHourCells({
    userId,
    type,
    since,
    timeZone,
    summed: isCumulativeDaySumType(type),
    bySource: true,
  });
  return cells.map((c) => ({
    value: c.value,
    measuredAt: c.measuredAt,
    // `bySource` names every cell's source.
    source: c.source!,
    deviceType: c.deviceType,
    // The cell read already kept one EXTERNAL token per hour (#1940).
    ingestTokenId: null,
    externalId: null,
  }));
}

/**
 * The latest `perType` readings of every type in `types`, oldest first, for
 * the multi-metric overview, and never less than the last 30 days of a type:
 * the rule {@link readRecentReadings} applies to one type, applied to each.
 * It read the newest 5 000 rows across all types at once, so a dense stream
 * (pulse every few minutes) filled the whole read within days and every other
 * type fell out of the overview. One index descent per type now bounds each
 * type on its own; the descent is `readNewestRowsPerType`'s, so the statement
 * that keeps the planner on it exists once. A type whose newest `perType`
 * readings span less than 30 days (a watch's pulse fills 365 in a quarter of
 * an hour) is read over the 30 days instead, as rows or hour cells.
 */
export async function readLatestReadingsPerType(
  userId: string,
  types: readonly MeasurementType[],
  timeZone: string,
  now: Date = new Date(),
  perType: number = RECENT_READINGS,
): Promise<Array<RecentReading & { type: MeasurementType }>> {
  if (types.length === 0) return [];
  const { rows } = await readNewestRowsPerType(userId, types, {
    perTypeCap: perType,
  });
  const since = new Date(now.getTime() - RECENT_MIN_DAYS * DAY_MS);
  const byType = new Map<MeasurementType, SourcedReading[]>();
  for (const r of rows) {
    const list = byType.get(r.type) ?? [];
    list.push({
      value: r.value,
      measuredAt: r.measuredAt,
      timeZone: r.timeZone,
      source: r.source,
      deviceType: r.deviceType,
      ingestTokenId: r.ingestTokenId,
      externalId: r.externalId,
    });
    byType.set(r.type, list);
  }
  const out: Array<RecentReading & { type: MeasurementType }> = [];
  for (const type of types) {
    const list = byType.get(type);
    if (!list) continue;
    // Oldest first, so the first row is the oldest of the newest `perType`.
    const shortWindow = list.length >= perType && list[0].measuredAt > since;
    const readings = await pickDaySource(
      userId,
      type,
      timeZone,
      shortWindow
        ? await readWindowReadings(userId, type, since, timeZone)
        : list,
    );
    for (const r of readings) out.push({ type, ...r });
  }
  return out.sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
}
