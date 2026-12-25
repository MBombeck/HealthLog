/**
 * The queue facts of `medication-low-stock.ts`: its name and, where it has them, its
 * schedule and concurrency. They live apart from the handler so the worker
 * registry and every sender can read them without loading the job.
 */
/** Pg-boss queue + cron — imported by the reminder worker's bootstrap. */
export const MEDICATION_LOW_STOCK_QUEUE = "medication-low-stock";

/** Once an hour; `MEDICATION_LOW_STOCK_LOCAL_HOUR` picks whose turn it is. */
export const MEDICATION_LOW_STOCK_CRON = "11 * * * *";
/**
 * The person's local hour the alert goes out in: "order a refill" is an
 * errand, so it comes when a pharmacy opens and never at night.
 */
export const MEDICATION_LOW_STOCK_LOCAL_HOUR = 9;
