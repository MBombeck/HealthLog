/**
 * Daily cleanup for the `audit_logs` table.
 *
 * audit (GDPR Art. 5(1)(e) "storage limitation"): audit log accumulates
 * IP + city + login events forever. Without retention, a self-hosted
 * deployment is non-compliant with the principle that personal data must
 * not be stored "longer than is necessary".
 *
 * Default retention is 365 days (configurable via AUDIT_LOG_RETENTION_DAYS
 * env). Rows older than the cutoff are deleted in a single bulk
 * `deleteMany`; runs daily via pg-boss.
 */
// account-deletion(file): the audit-trail retention sweep over rows, by age.
import type { PrismaClient } from "@/generated/prisma/client";
import { purgeInBatches, type PurgeOutcome } from "@/lib/jobs/purge-batch";
import { retentionDays } from "@/lib/jobs/retention-days";

export const DEFAULT_AUDIT_LOG_RETENTION_DAYS = 365;

export function getAuditLogRetentionDays(): number {
  // Under a week is a slip (seconds, say) that would empty a fresh table.
  return retentionDays("AUDIT_LOG_RETENTION_DAYS", {
    fallback: DEFAULT_AUDIT_LOG_RETENTION_DAYS,
    min: 7,
  });
}

/**
 * Delete audit rows past the retention horizon, in bounded batches.
 *
 * Until v1.33.0 this was one unbounded `deleteMany` on `created_at < cutoff`.
 * Every index on the table leads with `user_id` or `action`, so the predicate
 * had none and the statement planned a sequential scan plus index maintenance
 * on every removed row. Past the 60-second `statement_timeout` that aborts and
 * rolls back, and the next night repeats it against the same rows — a
 * retention window that can never close on an instance that has accumulated
 * enough of them. Migration 0276 adds the `created_at` index; the batching
 * keeps any single statement bounded regardless.
 */
export async function cleanupOldAuditLogs(
  prisma: PrismaClient,
  now: Date = new Date(),
): Promise<PurgeOutcome> {
  const days = getAuditLogRetentionDays();
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  return purgeInBatches({
    findIds: async (take) =>
      (
        await prisma.auditLog.findMany({
          where: { createdAt: { lt: cutoff } },
          select: { id: true },
          take,
        })
      ).map((row) => row.id),
    // The audit log is append-only for the app (migration 0569): the sweep
    // deletes through the owner's function, which takes only rows older than
    // the cutoff and refuses a cutoff less than six days back. The cutoff is
    // bound as an ISO instant read as UTC, the zone of the column.
    deleteIds: async (ids) => {
      const [row] = await prisma.$queryRaw<{ count: number }[]>`
        SELECT "audit_logs_purge"(
          ${ids}::text[],
          (${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')::timestamp(3)
        ) AS count`;
      return Number(row?.count ?? 0);
    },
  });
}
