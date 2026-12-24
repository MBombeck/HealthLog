-- Apple Health: which direct source delivered what, and Apple's own zones.
--
-- `healthkit_skip_periods`: one row per span in which a direct integration
-- (Withings, Oura, ...) delivered one metric. The iPhone is told to leave
-- that maker's app out of its upload for the span, and to send everything
-- outside it. The partial unique index holds one open span per source and
-- metric, so two reads at once cannot open two. Empty on upgrade; the first
-- read of the Apple Health settings fills it.
--
-- `workouts.heart_rate_zones`: the effort zones Apple recorded with the
-- workout. Nullable without a default, so no rewrite and no change to any
-- existing row.
--
-- Rerunnable: every statement is guarded. Reversibility: drop the table and
-- the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "healthkit_skip_periods" (
        "id"                TEXT NOT NULL,
        "user_id"           TEXT NOT NULL,
        "source"            "measurement_source" NOT NULL,
        "type"              "measurement_type" NOT NULL,
        "since"             TIMESTAMP(3) NOT NULL,
        "until"             TIMESTAMP(3),
        "last_delivered_at" TIMESTAMP(3) NOT NULL,
        "created_at"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at"        TIMESTAMP(3) NOT NULL,

        CONSTRAINT "healthkit_skip_periods_pkey" PRIMARY KEY ("id")
    );

    CREATE INDEX IF NOT EXISTS "healthkit_skip_periods_user_id_idx"
        ON "healthkit_skip_periods" ("user_id");
    CREATE UNIQUE INDEX IF NOT EXISTS "healthkit_skip_periods_one_open"
        ON "healthkit_skip_periods" ("user_id", "source", "type")
        WHERE "until" IS NULL;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'healthkit_skip_periods_user_id_fkey'
    ) THEN
        ALTER TABLE "healthkit_skip_periods"
            ADD CONSTRAINT "healthkit_skip_periods_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    ALTER TABLE "workouts"
        ADD COLUMN IF NOT EXISTS "heart_rate_zones" JSONB;
END
$migration$;
