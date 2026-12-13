-- The person's own rating of a night (the sleep-quality item of the
-- Consensus Sleep Diary, 1 very poor to 5 very good), one MANUAL row per wake
-- day under `external_id` `sleep-rating:<YYYY-MM-DD>`.
--
--   SLEEP_QUALITY_SELF  <- the night card and the start page ask (score)
--
-- Purely additive: no existing row carries the value, and nothing in this
-- file uses it, so a value added here is not read in the same transaction.
-- IF NOT EXISTS keeps a replay after a lock timeout harmless. Enum values
-- cannot be dropped in PostgreSQL, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'SLEEP_QUALITY_SELF';
END
$migration$;
