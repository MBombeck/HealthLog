-- Per-account first day of the week (v1.51, #1809).
--
-- AUTO keeps the 1.50 behaviour: calendars, heatmaps and date pickers follow
-- the region the browser's language names, and weekly figures keep ISO weeks
-- (Monday to Sunday). MONDAY, SATURDAY and SUNDAY pin the first day for every
-- week-based view and aggregation. Display and read-time bucketing only:
-- no stored row changes.
--
-- Not null with a default, so existing rows read AUTO and the previous image
-- ignores the column after a rollback. Reversibility: drop the column, then
-- the type.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_type WHERE typname = 'week_start_preference'
    ) THEN
        CREATE TYPE "week_start_preference" AS ENUM ('AUTO', 'MONDAY', 'SATURDAY', 'SUNDAY');
    END IF;

    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "week_start" "week_start_preference" NOT NULL DEFAULT 'AUTO';
END
$migration$;
