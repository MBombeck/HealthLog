/**
 * The stored Withings measures a sync run compares its readings against.
 *
 * A run reads a window (the whole history on a full sync) and most of it is
 * usually stored already. One read of the stored rows in that window splits
 * it three ways: unchanged (nothing to write, nothing to refold), changed or
 * tombstoned (an update), and new (one batched insert).
 */
import { prisma } from "@/lib/db";
import type { MeasurementType } from "@/generated/prisma/client";

export interface StoredWithingsMeasure {
  id: string;
  value: number;
  deletedAt: Date | null;
  deletedByPersonAt: Date | null;
}

/** The key a reading and its stored row share: type and instant. */
export function measureKey(type: string, measuredAt: Date): string {
  return `${type}|${measuredAt.getTime()}`;
}

/**
 * The stored rows between the earliest and the latest incoming reading,
 * keyed by {@link measureKey}. Nothing incoming reads nothing.
 */
export async function storedMeasuresByKey(
  userId: string,
  incoming: ReadonlyArray<{ type: string; measuredAt: Date }>,
): Promise<Map<string, StoredWithingsMeasure>> {
  const byKey = new Map<string, StoredWithingsMeasure>();
  if (incoming.length === 0) return byKey;
  let first = incoming[0]!.measuredAt;
  let last = first;
  for (const m of incoming) {
    if (m.measuredAt < first) first = m.measuredAt;
    if (m.measuredAt > last) last = m.measuredAt;
  }
  const stored = await prisma.measurement.findMany({
    where: {
      userId,
      source: "WITHINGS",
      sleepStage: null,
      type: {
        in: [...new Set(incoming.map((m) => m.type as MeasurementType))],
      },
      measuredAt: { gte: first, lte: last },
    },
    select: {
      id: true,
      type: true,
      measuredAt: true,
      value: true,
      deletedAt: true,
      deletedByPersonAt: true,
    },
  });
  for (const row of stored) {
    byKey.set(measureKey(row.type, row.measuredAt), row);
  }
  return byKey;
}
