/**
 * Daily cleanup for the `coach_messages` table.
 *
 * v1.18.7 retention (GDPR Art. 5(1)(e) "storage limitation"): the Coach
 * persists every turn's prose as an encrypted `encryptedContent` Bytes
 * column. The table is append-only and grows forever — a daily Coach user
 * accrues rows indefinitely with no lifecycle. The conversation history is
 * useful context, but stale beyond a year it is dead weight inflating the
 * table and the `(conversation_id, created_at)` indexes.
 *
 * Default retention is 365 days (configurable via COACH_MESSAGE_RETENTION_DAYS
 * env). Rows older than the cutoff are deleted in bounded batches
 * (`purge-batch.ts`) over `coach_messages_created_at_idx` (migration 0517);
 * one unbounded DELETE without that index read the whole table, which the
 * first run after a long gap, or a shortened retention, could not finish.
 * Runs daily via pg-boss.
 *
 * The retention floor is 30 days: a misconfigured tiny value never nukes
 * recent, in-context conversation history. Content stays encrypted at rest
 * until the moment it is hard-deleted; there is no plaintext path.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { purgeInBatches } from "@/lib/jobs/purge-batch";
import { retentionDays } from "@/lib/jobs/retention-days";

export const DEFAULT_COACH_MESSAGE_RETENTION_DAYS = 365;

export function getCoachMessageRetentionDays(): number {
  // The nudge frequency gate and the conversation rail read the last weeks,
  // so a window under 30 days is a slip.
  return retentionDays("COACH_MESSAGE_RETENTION_DAYS", {
    fallback: DEFAULT_COACH_MESSAGE_RETENTION_DAYS,
    min: 30,
  });
}

export async function cleanupOldCoachMessages(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<number> {
  const days = getCoachMessageRetentionDays();
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  // account-deletion: retention ages rows out whatever their account's state; a frozen record keeps no more than an active one.
  const { deleted } = await purgeInBatches({
    findIds: async (take) =>
      // account-deletion: retention, as above.
      (
        await prisma.coachMessage.findMany({
          where: { createdAt: { lt: cutoff } },
          select: { id: true },
          orderBy: { createdAt: "asc" },
          take,
        })
      ).map((row) => row.id),
    deleteIds: async (ids) =>
      (await prisma.coachMessage.deleteMany({ where: { id: { in: ids } } }))
        .count,
  });
  return deleted;
}
