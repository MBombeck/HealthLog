/**
 * The queue facts of `coach-nudge.ts`: its name and, where it has them, its
 * schedule and concurrency. They live apart from the handler so the worker
 * registry and every sender can read them without loading the job.
 */
/** Pg-boss queue + cron — imported by the reminder worker's bootstrap. */
export const COACH_NUDGE_QUEUE = "coach-nudge";

/** Once an hour; `COACH_NUDGE_LOCAL_HOUR` picks whose morning it is. */
export const COACH_NUDGE_CRON = "17 * * * *";
/** The person's local hour the nudge goes out in: its greeting says morning. */
export const COACH_NUDGE_LOCAL_HOUR = 7;
