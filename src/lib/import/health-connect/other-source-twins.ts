/** The cross-source check of a Health Connect write, beside `sink.ts`. */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  measuredAtMatch,
  MEASURED_AT_TOLERANCE_MS,
  valuesMatch,
} from "@/lib/measurements/cross-source-merge";

import { HC_SOURCE, type PendingRow, type RowOutcome } from "./pending";

/**
 * The same reading already stored under another source (same type and
 * value within two seconds) is left out. The connected-integration skip
 * removes the known duplicates by app; this catches what it cannot name,
 * such as a reading typed into HealthLog and into a phone app alike.
 */
export async function withoutOtherSourceTwins(
  prisma: PrismaClient,
  userId: string,
  rows: readonly PendingRow[],
  indexes: number[],
  outcomes: RowOutcome[],
): Promise<number[]> {
  if (indexes.length === 0) return indexes;
  let from = Infinity;
  let to = -Infinity;
  for (const i of indexes) {
    const t = rows[i]!.measuredAt.getTime();
    if (t < from) from = t;
    if (t > to) to = t;
  }
  // Spot types only: the dense types (heart rate, sleep) never take this
  // check, so the read is bounded by one batch's window of sparse readings.
  const spotTypes = [...new Set(indexes.map((i) => rows[i]!.type))];
  const others = await prisma.measurement.findMany({
    where: {
      userId,
      source: { not: HC_SOURCE },
      deletedAt: null,
      type: { in: spotTypes },
      measuredAt: {
        gte: new Date(from - MEASURED_AT_TOLERANCE_MS),
        lte: new Date(to + MEASURED_AT_TOLERANCE_MS),
      },
    },
    select: { type: true, value: true, measuredAt: true },
    orderBy: { measuredAt: "asc" },
  });
  if (others.length === 0) return indexes;
  const byType = new Map<string, typeof others>();
  for (const o of others) {
    const list = byType.get(o.type);
    if (list) list.push(o);
    else byType.set(o.type, [o]);
  }
  return indexes.filter((i) => {
    const row = rows[i]!;
    const list = byType.get(row.type);
    if (!list) return true;
    const twin = list.some(
      (o) =>
        measuredAtMatch(o.measuredAt, row.measuredAt) &&
        valuesMatch(o.value, row.value),
    );
    if (twin) {
      outcomes[i] = {
        status: "skipped",
        reason: "same_reading_other_source",
      };
    }
    return !twin;
  });
}
