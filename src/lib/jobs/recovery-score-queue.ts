/**
 * The queue facts of `recovery-score.ts`: its name and, where it has them, its
 * schedule and concurrency. They live apart from the handler so the worker
 * registry and every sender can read them without loading the job.
 */
export const RECOVERY_SCORE_QUEUE = "recovery-score-compute";

/**
 * Daily at 04:55 Europe/Berlin, the last of the three score passes: the
 * training load in the blend reads the strain the 04:45 pass stored.
 */
export const RECOVERY_SCORE_CRON = "55 4 * * *";
