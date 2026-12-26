-- A meal the person deleted stays deleted once its tombstone is purged.
--
-- The tombstone is what refuses the tracker's re-post, and the nightly purge
-- takes it after `TOMBSTONE_RETENTION_DAYS`. `meal_import_keys` keeps the key
-- of such a meal from then on, as `lab_result_import_keys` does for lab
-- results: account, source and the source's own id, no name and no amounts.
--
-- Only a deletion the person made is kept, so a tombstone has to say that it
-- is one: `meal_entries.deleted_by_person_at`, the same instant as
-- `deleted_at`. Existing tombstones are stamped where a
-- `nutrition.meals.delete` audit row names the meal; the log goes back further
-- than any tombstone does. One that neither this nor 0727 can place is
-- refused for as long as it stands and then forgotten, as before.
--
-- Nothing else is written; `updated_at` stays. A rerun stamps nothing new.
--
-- Reversibility: dropping the table forgets the deletions it remembers, and
-- the next full send of a tracker writes those meals again.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "meal_entries"
        ADD COLUMN IF NOT EXISTS "deleted_by_person_at" TIMESTAMP(3);

    CREATE TABLE IF NOT EXISTS "meal_import_keys" (
        "user_id" TEXT NOT NULL,
        "source" TEXT NOT NULL,
        "external_id" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "meal_import_keys_pkey"
            PRIMARY KEY ("user_id", "source", "external_id"),
        CONSTRAINT "meal_import_keys_user_id_fkey" FOREIGN KEY ("user_id")
            REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    UPDATE "meal_entries" m SET "deleted_by_person_at" = m."deleted_at"
    FROM (
        SELECT DISTINCT a."user_id",
               substring(a."details" from '"mealId":"([^"]+)"') AS "meal_id"
        FROM "audit_logs" a
        WHERE a."action" = 'nutrition.meals.delete'
    ) d
    WHERE m."id" = d."meal_id"
      AND m."user_id" = d."user_id"
      AND m."deleted_at" IS NOT NULL
      AND m."source_deleted_at" IS NULL
      AND m."deleted_by_person_at" IS NULL;
END
$migration$;
