/**
 * A day total taken back because the phone found its day without a record and
 * no other phone counted one: a total of 0 that carries `replaces`
 * (`./phone-figures`). The row becomes a tombstone, since a day without a
 * record has no figure rather than a figure of 0.
 *
 * The tombstone keeps when the phone computed that, so a total from before it,
 * delivered late, stays out (`isStaleStatsWrite`), and a later one is stored
 * again.
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { computedLater } from "@/lib/measurements/computed-at";
import { confirmComputedAt } from "@/lib/measurements/confirm-computed-at";

import type { RowOutcome } from "@/lib/import/health-connect/pending";

/** In the caller's transaction, under the account's measurement lock. */
export async function takeBackDayTotal(
  tx: Prisma.TransactionClient,
  row: { userId: string; type: MeasurementType; externalId: string },
  computedAt: Date | undefined,
): Promise<RowOutcome> {
  const stored = await tx.measurement.findFirst({
    where: { ...row, source: "HEALTH_CONNECT" },
    select: { id: true, value: true, deletedAt: true, statsComputedAt: true },
  });
  if (!stored) return { status: "unchanged" };
  if (computedLater(stored.statsComputedAt, computedAt)) {
    return { status: "skipped", reason: "stale" };
  }
  if (stored.deletedAt) {
    // Found empty again: the later time counts from now on.
    const { id, value, statsComputedAt } = stored;
    await confirmComputedAt(tx, row.userId, [
      { id, value, stored: statsComputedAt, sent: computedAt },
    ]);
    return { status: "unchanged" };
  }
  await tx.measurement.update({
    where: { id: stored.id },
    data: {
      deletedAt: new Date(),
      ...(computedAt && { statsComputedAt: computedAt }),
      syncVersion: { increment: 1 },
    },
  });
  return { status: "updated" };
}
