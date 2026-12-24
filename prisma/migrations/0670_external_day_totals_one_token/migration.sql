-- Summed day totals from two EXTERNAL access tokens: one writer per hour.
--
-- Two bridges sending the same day's steps (or active energy, distance, any
-- summed day type) through two access tokens were added together, because
-- the rollup writer folds every EXTERNAL reading of a day into one row. The
-- writer now keeps one token per hour for the summed types (#1940, see
-- `src/lib/analytics/source-rank-sql.ts`). Stored rows are not
-- rewritten on their own: the boot backfill and the write hooks refold only
-- missing or touched days, so a day folded before this release would keep
-- the sum until a write touched it. The pick is per hour: within an hour
-- the token with the larger total is kept, so a double-reported day reads
-- once while a handover day keeps both halves.
--
-- This migration marks those days for the existing full fold instead of
-- recomputing them here. It clears the reading extremes of the EXTERNAL DAY
-- rows whose day holds readings of more than one token; the boot discovery
-- (`enqueueBootTimeRollupBackfill`, second arm) enqueues a full fold for every
-- account with such a row, and the fold writes the day again with the
-- extremes filled. Until then a reader that needs the extremes reads live, as
-- it did while 0417 converged.
--
-- Scope: every type, not only the summed ones. A refold of a day that is not
-- a sum writes the same values again, so a wider mark costs a fold and
-- changes nothing, and the list of summed types stays in code only.
--
-- Bounded to the fold window (`ROLLUP_FOLD_WINDOW_MS`, 5 x 365 days): the
-- fold rewrites nothing older, and the discovery only looks inside it.
--
-- Idempotent: a rerun marks the same rows, which the next fold fills again.
-- Reversibility (down): nothing to undo; the fold restores the columns.
--
-- One transaction (the DO block); the statement timeout bounds the update.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    UPDATE measurement_rollups r
    SET "reading_min_value" = NULL,
        "reading_max_value" = NULL
    FROM (
      SELECT m."user_id", m."type", date_trunc('day', m."measured_at") AS day
      FROM measurements m
      WHERE m."source" = 'EXTERNAL'::"measurement_source"
        AND m."ingest_token_id" IS NOT NULL
        AND m."deleted_at" IS NULL
        AND m."measured_at" >= (now() AT TIME ZONE 'UTC') - interval '1825 days'
      GROUP BY 1, 2, 3
      HAVING COUNT(DISTINCT m."ingest_token_id") > 1
    ) d
    WHERE r."user_id" = d."user_id"
      AND r."type" = d."type"
      AND r."granularity" = 'DAY'
      AND r."bucket_start" = d.day
      AND r."source" = 'EXTERNAL'::"measurement_source";
END
$migration$;
