-- Questions for a planned visit: one row per question, in the person's order,
-- with a done flag. The text is ciphertext, sealed like the visit reason.
--
-- A new table and nothing else, so an image without it runs unchanged.
--
-- Rerunnable: the table, its indexes and keys are guarded.
-- Reversibility: drop the table.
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
        "created_at"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at"     TIMESTAMP(3) NOT NULL,

        CONSTRAINT "encounter_questions_pkey" PRIMARY KEY ("id")
    );

    CREATE INDEX IF NOT EXISTS "encounter_questions_encounter_id_position_idx"
        ON "encounter_questions" ("encounter_id", "position");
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
