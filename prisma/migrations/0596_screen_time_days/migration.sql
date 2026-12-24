-- Screen time from the Android sync, part two: one row per user and local
-- day with the minutes per app category and, only while the phone's app
-- switch is on, the per-app minutes sealed at rest in a BYTEA column through
-- the shared codec. There is no plaintext twin.
--
-- Purely additive: one table, nothing existing changes shape, nothing to
-- backfill. Every statement is guarded, the foreign key included, so a
-- lock-timeout retry runs the file again without a change.
-- Reversibility: dropping the table restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "screen_time_days" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "day" DATE NOT NULL,
        "partial" BOOLEAN NOT NULL DEFAULT false,
        "computed_at" TIMESTAMP(3) NOT NULL,
        "categories" JSONB NOT NULL,
        "apps_encrypted" BYTEA,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "screen_time_days_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "screen_time_days_user_id_day_key" ON "screen_time_days"("user_id", "day");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'screen_time_days_user_id_fkey') THEN
        ALTER TABLE "screen_time_days"
            ADD CONSTRAINT "screen_time_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
