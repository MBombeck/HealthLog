/**
 * The queue facts of `lab-biomarker-backfill.ts`: its name and concurrency.
 * They live apart from the handler so the worker registry and every sender
 * can read them without loading the job.
 */
export const LAB_BIOMARKER_BACKFILL_QUEUE = "lab-biomarker-backfill";

/**
 * Serial concurrency — the per-user pass is a short burst of grouped writes;
 * concurrency-1 keeps it off the request pool, matching the other backfill
 * queues.
 */
export const LAB_BIOMARKER_BACKFILL_CONCURRENCY = 1;
