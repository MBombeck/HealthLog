import type { Prisma } from "@/generated/prisma/client";

/**
 * The columns a night reader selects for `reconstructSleepNights` and its
 * siblings. The writer of a stage row is its source, its device and, on an
 * `EXTERNAL` row, the token it arrived with, so two HealthKit apps behind
 * one source, or two bridges behind `EXTERNAL`, never blend into one night.
 * `externalId` names the session a source recorded (`session-mark.ts`).
 */
export const SLEEP_STAGE_ROW_SELECT = {
  value: true,
  measuredAt: true,
  sleepStage: true,
  externalId: true,
  source: true,
  deviceType: true,
  ingestTokenId: true,
} as const satisfies Prisma.MeasurementSelect;
