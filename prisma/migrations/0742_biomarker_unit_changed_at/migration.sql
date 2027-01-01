-- When a marker was last given another unit. For a month after it a number
-- that names no unit may still be in the old one (src/lib/labs/unit-moved.ts).
-- NULL on every marker whose unit never changed.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "biomarkers"
        ADD COLUMN IF NOT EXISTS "unit_changed_at" TIMESTAMPTZ(3);
END
$migration$;
