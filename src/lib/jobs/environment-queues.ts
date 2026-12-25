/**
 * The queue facts of `environment-fetch.ts` and
 * `environment-air-quality-history.ts`: names, schedules and concurrency. They
 * live apart from the handlers so the worker registry and every sender can
 * read them without loading the weather service.
 */
export const ENVIRONMENT_FETCH_QUEUE = "environment-fetch";

/** Daily 01:10 Europe/Berlin, early, before the maintenance window so
 * the night's weather rows exist before any briefing/insight pre-gen reads. */
export const ENVIRONMENT_FETCH_CRON = "10 1 * * *";

export const ENVIRONMENT_FETCH_CONCURRENCY = 1;

export const ENVIRONMENT_AQ_HISTORY_QUEUE = "environment-aq-history";

/** Daily 01:40 Europe/Berlin, after the nightly environment fetch. */
export const ENVIRONMENT_AQ_HISTORY_CRON = "40 1 * * *";
