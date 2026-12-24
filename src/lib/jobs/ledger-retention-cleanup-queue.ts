/**
 * The queue facts of `ledger-retention-cleanup.ts`: its name and schedule.
 * They live apart from the handler so the worker registry can read them
 * without loading the job and the ask modules it reads its row keys from.
 */
export const LEDGER_RETENTION_CLEANUP_QUEUE = "ledger-retention-cleanup";
/** Daily at 03:58 Europe/Berlin, the last slot of the 03:xx window. */
export const LEDGER_RETENTION_CLEANUP_CRON = "58 3 * * *";
