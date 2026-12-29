/**
 * The queue facts of `offhost-purge.ts`: its name and, where it has them, its
 * schedule, concurrency and send options. They live apart from the job so the
 * worker registry and every sender can read them without loading it.
 */
export const OFFHOST_PURGE_QUEUE = "offhost-backup-purge";

/** 04:40, after the nightly upload (03:10, on Sundays behind the weekly backup) has had its hour. */
export const OFFHOST_PURGE_CRON = "40 4 * * *";

/**
 * `where` on `OffhostPurgeRequest`: due at `now`. A data wipe holds its
 * request back to the end of the deletion grace window (`notBefore`).
 */
export function offhostPurgeDue(now: Date) {
  return { OR: [{ notBefore: null }, { notBefore: { lte: now } }] };
}
