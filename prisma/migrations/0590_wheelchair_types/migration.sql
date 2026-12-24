-- Wheelchair activity as measurement types of its own.
--
--   WHEELCHAIR_PUSHES    <- HealthKit pushCount, Health Connect WheelchairPushesRecord (count, day sum)
--   WHEELCHAIR_DISTANCE  <- HealthKit distanceWheelchair (m, day sum)
--
-- Purely additive: no existing row carries the values, and nothing in this
-- file uses them, so a value added here is not read in the same transaction.
-- IF NOT EXISTS keeps a replay after a lock timeout harmless. Enum values
-- cannot be dropped in PostgreSQL, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'WHEELCHAIR_PUSHES';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'WHEELCHAIR_DISTANCE';
END
$migration$;
