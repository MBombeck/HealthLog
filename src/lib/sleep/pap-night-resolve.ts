/**
 * Which stored night a sleep apnea figure belongs to, over rows already read.
 * `pap-night-store.ts` says the rule in words and asks it before every write;
 * the entry form asks it before it sends, so a figure typed for one date
 * cannot land on the night beside it.
 *
 * Pure, no database.
 */
import { isPapType } from "@/lib/sleep/pap-nights";
import { readingDayKey } from "@/lib/tz/reading-zone";

/**
 * The external id of a PAP reading, `pap-night:<wake day>`; null for every
 * other type. `tz` is the account's zone, the reading's own wins.
 */
export function papNightExternalId(
  reading: { type: string; measuredAt: Date; timeZone?: string | null },
  tz: string,
): string | null {
  if (!isPapType(reading.type)) return null;
  return `pap-night:${readingDayKey(reading.measuredAt, reading.timeZone, tz)}`;
}

/** A figure looking for its night. */
export interface NightReading {
  type: string;
  source: string;
  measuredAt: Date;
  /** The reading's own zone, when its sender named one. */
  timeZone?: string | null;
}

export interface NightRow extends NightReading {
  externalId: string | null;
  timeZone: string | null;
  deletedAt: Date | null;
}

/**
 * Whose value of a night counts when nobody changed the order. The hand entry
 * says what the person means the night to hold; the script brings it every
 * morning, a file now and then.
 */
export const PAP_SOURCE_ORDER = [
  "MANUAL",
  "EXTERNAL",
  "MCP",
  "TELEGRAM",
  "IMPORT",
] as const;

/**
 * How far apart two instants can lie and still meet in one key: a local day
 * is up to 25 hours long, and the same date is up to 26 hours apart in two
 * zones.
 */
export const NIGHT_REACH_MS = 51 * 60 * 60 * 1000;

/** Two ends of one night, by the clock, are closer than this. */
const ONE_NIGHT_MS = 12 * 60 * 60 * 1000;

/** Whether `at` lies on the night of `row`, read in the row's zone. */
export function isSameNight(row: NightReading, at: Date, tz: string): boolean {
  const zone = row.timeZone ?? tz;
  return (
    readingDayKey(row.measuredAt, zone, zone) === readingDayKey(at, zone, zone)
  );
}

/** Whether `reading` reports the night `row` holds. */
function reportsNightOf(
  row: NightRow,
  reading: NightReading,
  tz: string,
): boolean {
  const { measuredAt } = reading;
  if (!isSameNight(row, measuredAt, tz)) return false;
  const here = reading.timeZone ?? tz;
  return (
    here === (row.timeZone ?? tz) ||
    Math.abs(row.measuredAt.getTime() - measuredAt.getTime()) < ONE_NIGHT_MS ||
    readingDayKey(row.measuredAt, here, here) ===
      readingDayKey(measuredAt, here, here)
  );
}

/**
 * The row of `rows` this figure writes to (null for a night without one), and
 * the key and zone it is filed under. `tz` is the account's zone.
 */
export function resolvePapNight<R extends NightRow>(
  rows: readonly R[],
  reading: NightReading,
  tz: string,
): { stored: R | null; externalId: string; timeZone: string } {
  const at = reading.measuredAt.getTime();
  const distance = (row: R) => Math.abs(row.measuredAt.getTime() - at);
  const near = rows.filter(
    (row) => row.type === reading.type && distance(row) <= NIGHT_REACH_MS,
  );
  const best = near
    .filter((row) => reportsNightOf(row, reading, tz))
    .sort(
      (a, b) =>
        Number(distance(b) === 0) - Number(distance(a) === 0) ||
        Number(a.deletedAt !== null) - Number(b.deletedAt !== null) ||
        distance(a) - distance(b),
    );
  const day = papNightExternalId(reading, tz)!;
  const stored = best.find((row) => row.source === reading.source) ?? null;
  if (stored) {
    return {
      stored,
      externalId: stored.externalId ?? day,
      timeZone: stored.timeZone ?? tz,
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
    timeZone: (other ?? reading).timeZone ?? tz,
  };
}
