-- Which planned dose an intake row was decided for: the line of the plan, the
-- instant it was planned at, the zone the plan was read in, or that it was
-- outside any plan. All NULL on every row written before, which reads as
-- "not known"; nothing is backfilled.
--
-- `medication_schedules.line_id` is the id a line keeps when an edit replaces
-- its row. NULL means the row's own id.
--
-- No default, no index and no foreign key: adding the columns touches no row,
-- and no stored line can refuse or remove a dose.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "medication_schedules"
        ADD COLUMN IF NOT EXISTS "line_id" TEXT;

    ALTER TABLE "medication_intake_events"
        ADD COLUMN IF NOT EXISTS "plan_line_id" TEXT,
        ADD COLUMN IF NOT EXISTS "planned_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "planned_zone" TEXT,
        ADD COLUMN IF NOT EXISTS "outside_plan" BOOLEAN;
END
$migration$;
