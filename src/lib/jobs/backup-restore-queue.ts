/**
 * The queue facts of `backup-restore.ts`: its name and, where it has them, its
 * schedule and concurrency. They live apart from the handler so the worker
 * registry and every sender can read them without loading the job.
 */
export const BACKUP_RESTORE_QUEUE = "backup-restore";

/**
 * The look for restores whose worker is gone. A queue of its own, because the
 * restore queue runs one job at a time and waits for the heavy lane.
 */
export const BACKUP_RESTORE_SWEEP_QUEUE = "backup-restore-sweep";
export const BACKUP_RESTORE_SWEEP_CRON = "2-59/5 * * * *";
