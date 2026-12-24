/**
 * The stored Google Health rows a measurement batch is matched against.
 *
 * EVERY existing row (live AND tombstoned) for the batch's externalIds is read
 * in one query: a tombstoned match must take the UPDATE branch, or the insert
 * is silently dropped against its key (see TOMBSTONES RESURRECT in
 * `sync-core.ts`). The payload rides along so the update branch can skip a
 * no-op overwrite (the hourly 24 h overlap would bump `syncVersion` for
 * nothing).
 */
import { prisma } from "@/lib/db";
import type { SleepStage } from "@/generated/prisma/client";
import { getEvent } from "@/lib/logging/context";

export interface ProbedGoogleHealthRow {
  id: string;
  value: number;
  unit: string;
  measuredAt: Date;
  sleepStage: SleepStage | null;
  deletedAt: Date | null;
  deletedByPersonAt: Date | null;
}

/** The key a reading and its stored row share: `<type> <externalId>`. */
export function probeKey(type: string, externalId: string): string {
  return `${type} ${externalId}`;
}

/**
 * The stored rows for the given externalIds, keyed by {@link probeKey}. A
 * probe failure must not strand the batch: it reads as no stored rows, every
 * reading is treated as fresh, and `skipDuplicates` absorbs the collisions
 * until the next tick.
 */
export async function probeStoredRows(
  userId: string,
  externalIds: string[],
): Promise<Map<string, ProbedGoogleHealthRow>> {
  try {
    const existing = await prisma.measurement.findMany({
      where: {
        userId,
        source: "GOOGLE_HEALTH",
        externalId: { in: externalIds },
      },
      select: {
        id: true,
        type: true,
        externalId: true,
        value: true,
        unit: true,
        measuredAt: true,
        sleepStage: true,
        deletedAt: true,
        deletedByPersonAt: true,
      },
    });
    const byKey = new Map<string, ProbedGoogleHealthRow>();
    for (const { type, externalId, ...row } of existing) {
      if (externalId !== null) byKey.set(probeKey(type, externalId), row);
    }
    return byKey;
  } catch (err) {
    getEvent()?.addWarning(`google-health: row probe failed: ${err}`);
    return new Map();
  }
}
