-- `workouts.heart_rate_zones`: the effort zones Apple recorded with the
-- workout. Nullable without a default, so no rewrite and no change to any
-- existing row.
--
-- Rerunnable: the statement is guarded. Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "workouts"
        ADD COLUMN IF NOT EXISTS "heart_rate_zones" JSONB;
END
$migration$;
