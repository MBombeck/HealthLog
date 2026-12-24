/**
 * A day total taken back because the phone found its day without a record,
 * beside the sink (`@/lib/import/health-connect/sink`): a total of 0 that carries `replaces`
 * (`@/lib/measurements/day-total-replaces`). The row becomes a tombstone,
 * since a day without a record has no figure rather than a figure of 0.
 *
 * The tombstone keeps when the phone computed that, so a total from before it,
 * delivered late, stays out (`isStaleStatsWrite`), and a later one is stored
 * again.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { confirmComputedAt } from "@/lib/measurements/confirm-computed-at";
import {
  dayTotalRefusal,
  type ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";

import type { RowOutcome } from "@/lib/import/health-connect/pending";

export async function takeBackDayTotal(
  prisma: PrismaClient,
  row: { userId: string; type: MeasurementType; externalId: string },
  sent: { computedAt?: Date; replaces: ReplacedTotal },
): Promise<RowOutcome> {
  // Every measurement writer takes this lock first, so no total lands between
  // the comparison and the write.
  return underMeasurementLock(prisma, row.userId, async (tx) => {
    const stored = await tx.measurement.findFirst({
      where: { ...row, source: "HEALTH_CONNECT", deletedAt: null },
      select: { id: true, value: true, statsComputedAt: true },
    });
    if (!stored) {
      // Found empty again: the later time counts from now on.
      const emptied = await tx.measurement.findFirst({
        where: { ...row, source: "HEALTH_CONNECT", deletedAt: { not: null } },
        select: { id: true, value: true, statsComputedAt: true },
      });
      if (emptied) {
        const { id, value, statsComputedAt } = emptied;
        await confirmComputedAt(tx, row.userId, [
          { id, value, stored: statsComputedAt, sent: sent.computedAt },
        ]);
      }
      return { status: "unchanged" };
    }
    const reason = dayTotalRefusal(
      { total: stored.value, computedAt: stored.statsComputedAt },
      { total: 0, ...sent },
    );
    if (reason) return { status: "skipped", reason };
    await tx.measurement.update({
      where: { id: stored.id },
      data: {
        deletedAt: new Date(),
        ...(sent.computedAt && { statsComputedAt: sent.computedAt }),
        syncVersion: { increment: 1 },
      },
    });
    return { status: "updated" };
  });
}
