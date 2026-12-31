import type { RestoreClaim } from "@/lib/export/pre-restore-copy";

/** The row while this start of the job owns it. */
export interface RestoreJobStart {
  id: string;
  status: string;
  attempts: number;
}

/**
 * How one start of a restore job stands, from the job's row.
 *
 * `committedAt` is written by the restore's own transaction, so it is there
 * exactly when the restored data is. The update locks the row: against a
 * restore transaction that is still committing, which holds it from its last
 * write, and against the sweep, which would give the job to another worker
 * between this answer and what is done with it. `attempts` tells the starts
 * apart: the sweep never starts a committed job again, so a row with another
 * number says that this start did not commit.
 */
export function claimOfRestoreStart(start: RestoreJobStart): RestoreClaim {
  return async (tx) => {
    // account-deletion: one job by its id, asked by the start that runs it
    const open = await tx.backupRestoreJob.updateMany({
      where: { ...start, committedAt: null },
      data: { heartbeatAt: new Date() },
    });
    if (open.count === 1) return "open";
    const row = await tx.backupRestoreJob.findUnique({
      where: { id: start.id },
      select: { attempts: true, committedAt: true },
    });
    if (!row) return "unknown";
    return row.attempts === start.attempts && row.committedAt !== null
      ? "committed"
      : "released";
  };
}
