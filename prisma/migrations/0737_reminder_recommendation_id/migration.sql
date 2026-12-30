-- Recommended check-ups: which recommendation a check-up reminder was made
-- from, so the recommendation leaves the list while the reminder exists.
-- NULL on every reminder made by hand.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "measurement_reminders"
        ADD COLUMN IF NOT EXISTS "recommendation_id" TEXT;
END
$migration$;
