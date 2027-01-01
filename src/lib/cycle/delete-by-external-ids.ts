/**
 * Take back the Apple Health samples the iPhone app reports as deleted
 * (`DELETE /api/cycle/day-logs/by-external-ids`).
 *
 * A day the person entered something on stays, without what the sample had
 * brought (`takeBackSample`). Any other row goes the way `DELETE /api/cycle/day-logs/{id}` takes one: a soft
 * delete (`deletedAt` + `syncVersion`, so the sync feed carries the
 * tombstone), and in the same transaction the cycle that day opened, with the
 * preceding cycle re-anchored. Days are taken oldest first so each cycle
 * repair sees the days after it still in place, as a person deleting them one
 * by one would.
 *
 * A later re-post of a deleted externalId through the day-log bulk route
 * writes the day again, since many samples feed one day, but from empty
 * fields: nothing the deleted day held comes back (`day-log-write.ts`,
 * `tombstone-repost.ts`).
 */
import { prisma } from "@/lib/db";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { takeBackSample } from "@/lib/cycle/apple-health-day";
import { sampleMark } from "@/lib/cycle/apple-health-marks";
import { removeCycleStartedOn } from "@/lib/cycle/cycle-boundaries";
import { dayLogSymptomInclude } from "@/lib/cycle/dto";
import { APP_MINTED_SOURCE } from "@/lib/sync/external-id-delete";
import { withUserRowLock } from "@/lib/user-row-lock";

export async function deleteAppleHealthCycleDayLogs(
  userId: string,
  externalIds: readonly string[],
): Promise<{ deleted: number; removedCycles: number }> {
  if (externalIds.length === 0) return { deleted: 0, removedCycles: 0 };
  const byMark = new Map(externalIds.map((id) => [sampleMark(id), id]));
  const rows = await prisma.cycleDayLog.findMany({
    where: {
      userId,
      deletedAt: null,
      OR: [
        { source: APP_MINTED_SOURCE, externalId: { in: [...externalIds] } },
        { hcRecordRefs: { hasSome: [...byMark.keys()] } },
      ],
    },
    select: { id: true, externalId: true, hcRecordRefs: true },
    orderBy: { date: "asc" },
  });
  const asked = new Set(externalIds);
  let deleted = 0;
  let removedCycles = 0;
  for (const { id, externalId, hcRecordRefs } of rows) {
    const gone = new Set(hcRecordRefs.flatMap((ref) => byMark.get(ref) ?? []));
    if (externalId !== null && asked.has(externalId)) gone.add(externalId);
    const removed = await withUserRowLock(userId, async (db) => {
      let cycles = 0;
      let taken = false;
      for (const sample of gone) {
        const row = await db.cycleDayLog.findFirst({
          where: { id, userId, deletedAt: null },
          include: dayLogSymptomInclude,
        });
        if (!row) break;
        taken = true;
        const { removedCycle } = await takeBackSample(db, row, sample);
        if (removedCycle) cycles += 1;
      }
      return { taken, cycles };
    });
    if (removed.taken) deleted += 1;
    removedCycles += removed.cycles;
  }
  if (deleted > 0) invalidateUserHealthContext(userId);
  return { deleted, removedCycles };
}

/**
 * Soft-delete the given day-logs oldest first, each with the cycle it opened,
 * stamped by `deletion` with the source's stamp. Shared with the Health
 * Connect sync (`./delete-health-connect.ts`).
 */
export async function tombstoneCycleDayLogs(
  userId: string,
  unordered: ReadonlyArray<{ id: string; date: string }>,
  deletion: () => {
    deletedAt: Date;
    appleHealthDeletedAt: Date;
    externalId?: null;
  },
): Promise<{ deleted: number; removedCycles: number }> {
  const rows = [...unordered].sort((a, b) => a.date.localeCompare(b.date));
  let deleted = 0;
  let removedCycles = 0;
  for (const row of rows) {
    const removed = await withUserRowLock(userId, async (db) => {
      const { count } = await db.cycleDayLog.updateMany({
        where: { id: row.id, userId, deletedAt: null },
        data: { ...deletion(), syncVersion: { increment: 1 } },
      });
      if (count === 0) return { count, cycle: null };
      return { count, cycle: await removeCycleStartedOn(db, userId, row.date) };
    });
    deleted += removed.count;
    if (removed.cycle) removedCycles += 1;
  }

  // A removed day (possibly with its cycle) changes the cycle context the
  // cached analytics / snapshot / digest cells carry.
  if (deleted > 0) invalidateUserHealthContext(userId);
  return { deleted, removedCycles };
}
