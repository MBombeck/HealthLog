-- Which Health Connect cycle-detail record filled which field of a day.
--
-- The Android sync takes five cycle-detail records (intermenstrual bleeding,
-- basal body temperature, ovulation test, cervical mucus, sexual activity),
-- each onto one field of the day's log. Health Connect reports a deleted
-- record by its id alone, so the day keeps `<field>:<record uuid>` for every
-- field a record filled, and the delete takes back that field and nothing
-- else.
--
-- Not null with a constant default, so the previous image ignores it after a
-- rollback. Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "cycle_day_logs"
        ADD COLUMN IF NOT EXISTS "hc_record_refs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
END
$migration$;
