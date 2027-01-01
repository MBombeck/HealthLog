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
 * Pure, no database. Every chart loads this module; the night's key and the
 * rule behind it are in `pap-night-resolve.ts`.
 */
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
