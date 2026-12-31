-- An Apple Health medication that is one the person already tracks (#2247).
--
-- `medication_merges` names, for one Apple Health medication, the medication
-- it stands for. The row of the Apple Health medication stays as it is and is
-- hidden while the merge exists. `medication_merge_doses` says where each of
-- its doses went, so the merge can be taken back.
--
-- Rerunnable: every statement is guarded. Two new, empty tables; the foreign
-- keys take a short lock on "medications" and "users" and check no row.
-- Reversibility: the previous image ignores both tables. It would then show a
-- merged medication as an archived one without doses; nothing is lost.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "medication_merges" (
        "medication_id" TEXT NOT NULL,
        "into_id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "merged_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "was_active" BOOLEAN NOT NULL,
        "handed_over" JSONB NOT NULL DEFAULT '{}',

        CONSTRAINT "medication_merges_pkey" PRIMARY KEY ("medication_id"),
        CONSTRAINT "medication_merges_medication_id_fkey"
            FOREIGN KEY ("medication_id") REFERENCES "medications"("id")
            ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "medication_merges_into_id_fkey"
            FOREIGN KEY ("into_id") REFERENCES "medications"("id")
            ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "medication_merges_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "medication_merges_into_id_key"
        ON "medication_merges"("into_id");
    CREATE INDEX IF NOT EXISTS "medication_merges_user_id_idx"
        ON "medication_merges"("user_id");

    CREATE TABLE IF NOT EXISTS "medication_merge_doses" (
        "id" TEXT NOT NULL,
        "medication_id" TEXT NOT NULL,
        "kind" TEXT NOT NULL,
        "original_id" TEXT,
        "dose_id" TEXT,
        "replaced_id" TEXT,
        "external_id" TEXT,
        "taken_at" TIMESTAMP(3),
        "scheduled_for" TIMESTAMP(3),
        "dose_taken" TEXT,
        "injection_site" "injection_site",
        "filled_dose" TEXT,
        "filled_site" "injection_site",
        "health_deleted_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "medication_merge_doses_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "medication_merge_doses_medication_id_fkey"
            FOREIGN KEY ("medication_id")
            REFERENCES "medication_merges"("medication_id")
            ON DELETE CASCADE ON UPDATE CASCADE
    );
    CREATE INDEX IF NOT EXISTS "medication_merge_doses_medication_id_idx"
        ON "medication_merge_doses"("medication_id");
END
$migration$;
