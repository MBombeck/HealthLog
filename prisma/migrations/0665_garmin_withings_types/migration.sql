-- Garmin and Withings readings HealthLog dropped until now.
--
--   EXTRACELLULAR_WATER        <- Withings meastype 168 (kg)
--   INTRACELLULAR_WATER        <- Withings meastype 169 (kg)
--   NERVE_RESPONSE_SCORE       <- Withings meastype 196, Nerve Response Score (score)
--   MODERATE_ACTIVITY_MINUTES  <- Garmin intensityMinutes.moderate, Withings getactivity moderate (minutes, one per day)
--   VIGOROUS_ACTIVITY_MINUTES  <- Garmin intensityMinutes.vigorous, Withings getactivity intense (minutes, one per day)
--
-- Purely additive: no existing row carries the values, and nothing in this
-- file uses them, so a value added here is not read in the same transaction.
-- IF NOT EXISTS keeps a replay after a lock timeout harmless, and a database
-- that already has a value of the same name keeps it. Enum values cannot be
-- dropped in PostgreSQL, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'EXTRACELLULAR_WATER';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'INTRACELLULAR_WATER';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'NERVE_RESPONSE_SCORE';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'MODERATE_ACTIVITY_MINUTES';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'VIGOROUS_ACTIVITY_MINUTES';
END
$migration$;
