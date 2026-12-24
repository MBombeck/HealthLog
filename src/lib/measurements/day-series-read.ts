/**
 * `dayValueReadings` for a reader that holds an account's rows but not its
 * zone or source order: both are resolved here, once per request.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { resolveUserTimezone } from "@/lib/tz/resolver";

import { dayValueReadings, type DayValueSourceRow } from "./day-series";

export async function readDayValueReadings(
  userId: string,
  type: MeasurementType,
  rows: readonly DayValueSourceRow[],
): Promise<Array<{ value: number; measuredAt: Date }>> {
  if (rows.length === 0) return [];
  const [tz, priority] = await Promise.all([
    resolveUserTimezone(userId),
    loadUserSourcePriority(userId),
  ]);
  return dayValueReadings(type, rows, tz, priority);
}
