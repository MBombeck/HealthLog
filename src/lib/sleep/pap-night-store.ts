/**
 * Which stored night a sleep apnea figure belongs to. The one rule behind the
 * hand entry, the edit, the CSV and the JSON import.
 *
 * A row keeps the night it was filed under. It carries the zone its day was
 * read in (`Measurement.timeZone`), so a later change of the account's zone
 * moves no night: a figure is compared with a stored row in that row's zone,
 * and only a night nobody has reported yet is named by the zone of today. In
 * order:
 *
 *   1. the row of the same type, source and instant,
 *   2. the row of the same type and source whose local day the instant is on
 *      (after a journey east the next night can end on that day too, so then
 *      only when it is that day here as well, or less than 12 hours away),
 *   3. no own row, but another source has the night: its key and its zone, so
 *      every reader sees one night with two sources and not two nights,
 *   4. a new night, keyed by its day. After a journey two different nights
 *      can end on days of one name; the later one's key carries its instant,
 *      so it never lands on the first.
 */
import {
  Prisma,
  type MeasurementSource,
  type MeasurementType,
  type RecordingMethod,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  isPapType,
  PAP_TYPES,
  papNightExternalId,
} from "@/lib/sleep/pap-nights";
import { readingDayKey } from "@/lib/tz/reading-zone";

type NightClient = Pick<typeof prisma, "measurement">;

/**
 * A deleted value that gave its night to another entry (`releaseNight`).
 * Brought back, the night would stand twice.
 */
export const GAVE_UP_ITS_NIGHT = {
  type: { in: [...PAP_TYPES] },
  externalId: null,
} satisfies Prisma.MeasurementWhereInput;

/** A figure looking for its night. */
export interface NightReading {
  type: string;
  source: string;
  measuredAt: Date;
  /** The reading's own zone, when its sender named one. */
  timeZone?: string | null;
}

export interface StoredNight extends NightReading {
  id: string;
  externalId: string | null;
  timeZone: string | null;
  deletedAt: Date | null;
  recordingMethod: RecordingMethod | null;
}

export interface ResolvedNight {
  /** The row this figure writes to; null for a night without one. */
  stored: StoredNight | null;
  externalId: string;
  timeZone: string;
}

/**
 * How far apart two instants can lie and still meet in one key: a local day
 * is up to 25 hours long, and the same date is up to 26 hours apart in two
 * zones.
 */
const REACH_MS = 51 * 60 * 60 * 1000;

/** Two ends of one night, by the clock, are closer than this. */
const ONE_NIGHT_MS = 12 * 60 * 60 * 1000;

const NIGHT_SELECT = {
  id: true,
  type: true,
  source: true,
  externalId: true,
  measuredAt: true,
  timeZone: true,
  deletedAt: true,
  recordingMethod: true,
} as const satisfies Prisma.MeasurementSelect;

/** The stored nights around a set of readings, asked one reading at a time. */
export class PapNights {
  private constructor(
    private readonly tz: string,
    private readonly rows: StoredNight[],
  ) {}

  /**
   * Read the nights near `readings` (those of another type are ignored), the
   * deleted ones included. `tz` is the account's zone. `exceptId` leaves the
   * row out that is about to move.
   */
  static async load(
    client: NightClient,
    userId: string,
    tz: string,
    readings: readonly NightReading[],
    exceptId?: string,
  ): Promise<PapNights> {
    const pap = readings.filter((r) => isPapType(r.type));
    if (pap.length === 0) return new PapNights(tz, []);
    let from = Infinity;
    let to = -Infinity;
    for (const { measuredAt } of pap) {
      from = Math.min(from, measuredAt.getTime());
      to = Math.max(to, measuredAt.getTime());
    }
    const rows = await client.measurement.findMany({
      where: {
        userId,
        type: { in: [...new Set(pap.map((r) => r.type as MeasurementType))] },
        measuredAt: {
          gte: new Date(from - REACH_MS),
          lte: new Date(to + REACH_MS),
        },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: NIGHT_SELECT,
      orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
    });
    // A deleted row without a key gave its night to another entry
    // (`releaseNight`); it is kept for the sync feed only.
    return new PapNights(
      tz,
      rows.filter((r) => r.deletedAt === null || r.externalId !== null),
    );
  }

  private zoneOf(row: { timeZone?: string | null }): string {
    return row.timeZone ?? this.tz;
  }

  /** Whether `at` lies on the night of `row`, read in the row's zone. */
  isSameNight(row: NightReading, at: Date): boolean {
    const zone = this.zoneOf(row);
    return (
      readingDayKey(row.measuredAt, zone, zone) ===
      readingDayKey(at, zone, zone)
    );
  }

  /** Whether `reading` reports the night `row` holds. */
  private reportsNightOf(row: StoredNight, reading: NightReading): boolean {
    const { measuredAt } = reading;
    if (!this.isSameNight(row, measuredAt)) return false;
    const here = this.zoneOf(reading);
    return (
      here === this.zoneOf(row) ||
      Math.abs(row.measuredAt.getTime() - measuredAt.getTime()) <
        ONE_NIGHT_MS ||
      readingDayKey(row.measuredAt, here, here) ===
        readingDayKey(measuredAt, here, here)
    );
  }

  resolve(reading: NightReading): ResolvedNight {
    const at = reading.measuredAt.getTime();
    const distance = (row: StoredNight) =>
      Math.abs(row.measuredAt.getTime() - at);
    const near = this.rows.filter(
      (row) => row.type === reading.type && distance(row) <= REACH_MS,
    );
    const best = near
      .filter((row) => this.reportsNightOf(row, reading))
      .sort(
        (a, b) =>
          Number(distance(b) === 0) - Number(distance(a) === 0) ||
          Number(a.deletedAt !== null) - Number(b.deletedAt !== null) ||
          distance(a) - distance(b),
      );
    const day = papNightExternalId(reading, this.tz)!;
    const stored = best.find((row) => row.source === reading.source) ?? null;
    if (stored) {
      return {
        stored,
        externalId: stored.externalId ?? day,
        timeZone: this.zoneOf(stored),
      };
    }
    const other = best.find((row) => row.externalId !== null);
    const externalId = other?.externalId ?? day;
    const taken = near.some(
      (row) => row.source === reading.source && row.externalId === externalId,
    );
    return {
      stored: null,
      externalId: taken
        ? `${externalId}:${reading.measuredAt.toISOString()}`
        : externalId,
      timeZone: this.zoneOf(other ?? reading),
    };
  }

  /** Count a night in that this import is about to write. */
  add(reading: NightReading, night: ResolvedNight): void {
    if (night.stored) {
      night.stored.measuredAt = reading.measuredAt;
      night.stored.deletedAt = null;
      return;
    }
    this.rows.push({
      id: "",
      type: reading.type,
      source: reading.source,
      measuredAt: reading.measuredAt,
      externalId: night.externalId,
      timeZone: night.timeZone,
      deletedAt: null,
      recordingMethod: null,
    });
  }
}

/**
 * One writer of a record's nights at a time, held until the transaction ends:
 * two requests with the same new night would both find it missing.
 */
export async function lockPapNights(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`pap-nights:${userId}`}, 0))) AS lock`,
  );
}

/**
 * The columns an edit writes when it moves a figure to `measuredAt`: none
 * while the instant stays on the row's own night, the key and zone of the
 * new night otherwise. "taken" when that night has a live value. A deleted
 * value gives its night up, as it does to a new entry.
 */
export async function movePapNight(
  tx: Prisma.TransactionClient,
  existing: StoredNight & { userId: string },
  measuredAt: Date,
  tz: string,
): Promise<{ externalId?: string; timeZone?: string } | "taken"> {
  if (measuredAt.getTime() === existing.measuredAt.getTime()) return {};
  await lockPapNights(tx, existing.userId);
  const target = { type: existing.type, source: existing.source, measuredAt };
  const nights = await PapNights.load(
    tx,
    existing.userId,
    tz,
    [target],
    existing.id,
  );
  if (nights.isSameNight(existing, measuredAt)) return {};
  const { stored, externalId, timeZone } = nights.resolve(target);
  if (stored && stored.deletedAt === null) return "taken";
  if (stored) await releaseNight(tx, existing.userId, stored);
  return { externalId, timeZone };
}

/**
 * Take a deleted value off its night. The row stays, because a phone may not
 * have heard of the deletion yet, but without the key, and off its instant by
 * milliseconds: both are unique over deleted rows too.
 */
async function releaseNight(
  tx: Prisma.TransactionClient,
  userId: string,
  night: StoredNight,
): Promise<void> {
  const last = await tx.measurement.findFirstOrThrow({
    where: {
      userId,
      type: night.type as MeasurementType,
      source: night.source as MeasurementSource,
      measuredAt: {
        gte: night.measuredAt,
        lt: new Date(night.measuredAt.getTime() + 1_000),
      },
    },
    orderBy: { measuredAt: "desc" },
    select: { measuredAt: true },
  });
  await tx.measurement.update({
    where: { id: night.id },
    data: {
      externalId: null,
      measuredAt: new Date(last.measuredAt.getTime() + 1),
    },
  });
}
