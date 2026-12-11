/**
 * The queue facts of `health-connect-import-worker.ts` (its queue name and
 * concurrency) and of `health-connect-exercise-type-repair.ts` (its queue
 * name and singleton key). They live apart from the work so the registry, the
 * boot discovery and the upload routes can name the queues without loading
 * the parser or the repair.
 */
export const HEALTH_CONNECT_IMPORT_QUEUE = "health-connect-import";

/** One import at a time per worker: the SQLite read and the writes are heavy. */
export const HEALTH_CONNECT_IMPORT_CONCURRENCY = 1;

/** The one-shot repair of exercise types stored without their numbering. */
export const HC_EXERCISE_TYPE_REPAIR_QUEUE =
  "health-connect-exercise-type-repair";

/** One pass covers every account, so there is only ever one job. */
export const HC_EXERCISE_TYPE_REPAIR_SINGLETON_KEY =
  "health-connect-exercise-type-repair";
