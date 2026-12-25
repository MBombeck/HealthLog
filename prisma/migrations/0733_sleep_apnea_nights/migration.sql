-- The figures a sleep apnea device (CPAP, APAP, bilevel) reports for a night,
-- one row per night, type and source under `external_id`
-- `pap-night:<YYYY-MM-DD>`, the day of waking.
--
--   PAP_USAGE     <- how long the device ran (minutes)
--   PAP_AHI       <- the apnea-hypopnea index the device reports (events/h)
--   PAP_LEAK      <- the mask leak the device reports (L/min)
--   PAP_PRESSURE  <- the pressure the device reports (cmH2O)
--
-- Purely additive: no existing row carries a value, and nothing in this file
-- uses one, so a value added here is not read in the same transaction.
-- IF NOT EXISTS keeps a replay after a lock timeout harmless. Enum values
-- cannot be dropped in PostgreSQL, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'PAP_USAGE';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'PAP_AHI';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'PAP_LEAK';
    ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'PAP_PRESSURE';
END
$migration$;
