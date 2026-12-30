-- The guided home blood pressure week.
--
-- One table: when a week runs, in which zone, when the profile moved to
-- another one meanwhile, and the hours its reminders go out in. The readings stay ordinary measurements, and status, progress and
-- means are computed on every read, so nothing derived is stored and nothing
-- existing changes.
--
-- Rerunnable: the table, its indexes and its key are guarded.
-- Reversibility: dropping the table restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "bp_home_weeks" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "start_day" DATE NOT NULL,
        "planned_days" INTEGER NOT NULL DEFAULT 7,
        "time_zone" TEXT NOT NULL,
        "zone_changes" JSONB NOT NULL DEFAULT '[]',
        "morning_hour" INTEGER NOT NULL,
        "evening_hour" INTEGER NOT NULL,
        "reminders" BOOLEAN NOT NULL,
        "cancelled_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "bp_home_weeks_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX IF NOT EXISTS "bp_home_weeks_user_id_start_day_idx" ON "bp_home_weeks"("user_id", "start_day" DESC);
    CREATE INDEX IF NOT EXISTS "bp_home_weeks_start_day_idx" ON "bp_home_weeks"("start_day");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bp_home_weeks_user_id_fkey') THEN
        ALTER TABLE "bp_home_weeks"
            ADD CONSTRAINT "bp_home_weeks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
