-- SparkyFitness read-only nutrition integration.
--
-- Per-account sealed connection (base URL and read-only API key) on `users`,
-- plus the timestamp of the last completed 90-day full sync pass. Meals and
-- day totals reuse the existing `meal_entries` and `nutrient_intake_days`
-- tables under the `SPARKYFITNESS` source.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "sparkyfitness_url_encrypted" TEXT,
        ADD COLUMN IF NOT EXISTS "sparkyfitness_api_key_encrypted" TEXT,
        ADD COLUMN IF NOT EXISTS "sparkyfitness_last_full_sync_at" TIMESTAMP(3);
END
$migration$;
