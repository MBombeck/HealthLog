/**
 * The four figures a sleep apnea device (CPAP, APAP, bilevel) reports for a
 * night: how long it ran, its own apnea-hypopnea index, the mask leak and the
 * pressure. One value of each per night, as the device states it. HealthLog
 * neither derives nor rates them.
 *
 * A night is named by the day the person woke up on, as sleep nights are:
 * `measuredAt` is the end of the therapy and its local day is the night. The
 * row carries that day as its `externalId`, so the same night sent twice
 * lands on one row, whatever id or minute the sender used.
 *
 * A night without a row is unknown. Nothing here writes a zero for it, and no
 * reader may take the gap for a night without the mask; a device that ran for
 * no time says so with a usage of 0.
 *
 * Pure, no database.
 */
import { readingDayKey } from "@/lib/tz/reading-zone";

export const PAP_TYPES = [
  "PAP_USAGE",
  "PAP_AHI",
  "PAP_LEAK",
  "PAP_PRESSURE",
] as const;

const PAP_TYPE_SET: ReadonlySet<string> = new Set(PAP_TYPES);

export function isPapType(type: string): boolean {
  return PAP_TYPE_SET.has(type);
}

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
