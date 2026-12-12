-- The dense intraday fold as an operator setting (1.51).
--
-- `app_settings.dense_intraday_fold_enabled` and
-- `app_settings.dense_intraday_fold_days`: whether raw heart rate, SpO2 and
-- HRV samples are folded into hourly means, and after how many days. The
-- defaults are the behaviour every install had before the setting existed,
-- on after 90 days, so an upgrade changes nothing. The environment switch
-- `DENSE_INTRADAY_RETENTION_ENABLED=false` still overrides both.
--
-- Two NOT NULL columns with constant defaults and a CHECK on the singleton
-- row: no rewrite. IF NOT EXISTS and the constraint guard keep a replay
-- harmless. Reversibility: drop the columns.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "app_settings"
        ADD COLUMN IF NOT EXISTS "dense_intraday_fold_enabled" BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS "dense_intraday_fold_days" INTEGER NOT NULL DEFAULT 90;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'app_settings_dense_intraday_fold_days_check'
    ) THEN
        ALTER TABLE "app_settings"
            ADD CONSTRAINT "app_settings_dense_intraday_fold_days_check"
            CHECK ("dense_intraday_fold_days" IN (90, 180, 365));
    END IF;
END
$migration$;
