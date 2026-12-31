-- Vital signs a clinic recorded (#2175): a measurement source of their own for
-- the readings that arrive from Apple Health's Health Records. The rollups,
-- the source ladders and the labels are all keyed on the source, so under
-- APPLE_HEALTH such a reading would be averaged into the person's own day.
--
-- Adding an enum value inside a transaction is fine since PostgreSQL 12 as
-- long as the value is not used in it, and nothing here uses it.
--
-- Purely additive: no column, no backfill. IF NOT EXISTS keeps a replay
-- harmless. PostgreSQL cannot drop an enum value, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "measurement_source" ADD VALUE IF NOT EXISTS 'CLINIC';
END
$migration$;
