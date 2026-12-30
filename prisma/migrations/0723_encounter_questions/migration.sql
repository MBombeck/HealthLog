-- Questions for a planned visit: one row per question, in the person's order,
-- with a done flag. The text is ciphertext, sealed like the visit reason.
-- `external_id` is the app's own id for a question, at most once per visit, so
-- one sent again after a lost answer is stored once.
--
-- A share link also remembers the visit it was made for: a nullable column
-- without a default, NULL on every link that exists.
--
-- A visit remembers which of its questions were deleted, by id only, so a
-- create that arrives late does not bring one back.
--
-- A new table, a nullable column and one with a constant default, so an image
-- without them runs unchanged.
--
-- Rerunnable: the table, its indexes and keys and the columns are guarded.
-- Reversibility: drop the table and both columns.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "encounter_questions" (
        "id"             TEXT NOT NULL,
        "user_id"        TEXT NOT NULL,
        "encounter_id"   TEXT NOT NULL,
        "text_encrypted" BYTEA NOT NULL,
        "done"           BOOLEAN NOT NULL DEFAULT false,
        "position"       INTEGER NOT NULL,
        "external_id"    TEXT,
        "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at"     TIMESTAMP(3) NOT NULL,

        CONSTRAINT "encounter_questions_pkey" PRIMARY KEY ("id")
    );

    ALTER TABLE "encounters"
        ADD COLUMN IF NOT EXISTS "deleted_questions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

    ALTER TABLE "clinician_share_links"
        ADD COLUMN IF NOT EXISTS "encounter_id" TEXT;

    CREATE INDEX IF NOT EXISTS "encounter_questions_encounter_id_position_idx"
        ON "encounter_questions" ("encounter_id", "position");
    CREATE UNIQUE INDEX IF NOT EXISTS "encounter_questions_encounter_id_external_id_key"
        ON "encounter_questions" ("encounter_id", "external_id");
    CREATE INDEX IF NOT EXISTS "encounter_questions_user_id_idx"
        ON "encounter_questions" ("user_id");

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'encounter_questions_user_id_fkey'
    ) THEN
        ALTER TABLE "encounter_questions"
            ADD CONSTRAINT "encounter_questions_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'encounter_questions_encounter_id_fkey'
    ) THEN
        ALTER TABLE "encounter_questions"
            ADD CONSTRAINT "encounter_questions_encounter_id_fkey"
            FOREIGN KEY ("encounter_id") REFERENCES "encounters"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
