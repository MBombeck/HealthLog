/**
 * The queue facts of `strain-score.ts`: its name and, where it has them, its
 * schedule and concurrency. They live apart from the handler so the worker
 * registry and every sender can read them without loading the job.
 */
export const STRAIN_SCORE_QUEUE = "strain-score-compute";

/**
 * Daily at 04:45 Europe/Berlin, inside the existing maintenance window: after
 * the cumulative drain (03:45), the daily-mean consolidation and the insight
 * pre-generation (04:30), and before the readiness that reads its load.
 */
export const STRAIN_SCORE_CRON = "45 4 * * *";
