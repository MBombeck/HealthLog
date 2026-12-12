-- A treatment series links any number of conditions, the way a visit does.
--
-- `treatment_series_condition_links` has the shape of
-- `encounter_condition_links`: one row per (series, condition) pair, unique,
-- cascading from both ends and from the owner. Every series that names a
-- condition in `treatment_series.episode_id` today gets that condition as its
-- first link, with the series' own creation instant, so the condition it has
-- keeps its place.
--
-- `treatment_series.episode_id` stays as it is for one release: nothing
-- writes it any more and nothing reads it, and the previous image still reads
-- it after a rollback. It is dropped in the next minor.
--
-- Rerunnable: the table, its indexes and keys are guarded, and the copy skips
-- a pair that already has its row.
-- Reversibility: drop the table; `episode_id` was never changed.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "treatment_series_condition_links" (
        "id"         TEXT NOT NULL,
        "series_id"  TEXT NOT NULL,
        "episode_id" TEXT NOT NULL,
        "user_id"    TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "treatment_series_condition_links_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "treatment_series_condition_links_series_id_episode_id_key"
        ON "treatment_series_condition_links" ("series_id", "episode_id");
    CREATE INDEX IF NOT EXISTS "treatment_series_condition_links_episode_id_idx"
        ON "treatment_series_condition_links" ("episode_id");
    CREATE INDEX IF NOT EXISTS "treatment_series_condition_links_user_id_idx"
        ON "treatment_series_condition_links" ("user_id");

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'treatment_series_condition_links_series_id_fkey'
    ) THEN
        ALTER TABLE "treatment_series_condition_links"
            ADD CONSTRAINT "treatment_series_condition_links_series_id_fkey"
            FOREIGN KEY ("series_id") REFERENCES "treatment_series"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'treatment_series_condition_links_episode_id_fkey'
    ) THEN
        ALTER TABLE "treatment_series_condition_links"
            ADD CONSTRAINT "treatment_series_condition_links_episode_id_fkey"
            FOREIGN KEY ("episode_id") REFERENCES "illness_episodes"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'treatment_series_condition_links_user_id_fkey'
    ) THEN
        ALTER TABLE "treatment_series_condition_links"
            ADD CONSTRAINT "treatment_series_condition_links_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    INSERT INTO "treatment_series_condition_links"
        ("id", "series_id", "episode_id", "user_id", "created_at")
    SELECT 'tscl_' || md5(s."id" || s."episode_id"),
           s."id", s."episode_id", s."user_id", s."created_at"
      FROM "treatment_series" s
     WHERE s."episode_id" IS NOT NULL
    ON CONFLICT ("series_id", "episode_id") DO NOTHING;
END
$migration$;
