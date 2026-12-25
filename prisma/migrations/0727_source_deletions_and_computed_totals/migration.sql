-- Two columns, a table, and who deleted the meals that are tombstones already.
--
-- `meal_entries.source_deleted_at` holds the instant of `deleted_at` when the
-- source reported the deletion. Such a meal may come back when its source
-- sends it again; one deleted in HealthLog may not.
-- `nutrient_intake_days.computed_at` holds when the client computed a day
-- total, so an earlier one delivered late never replaces it.
-- `nutrient_day_removals` holds the same for a day that was taken back and has
-- no row left to hold it.
--
-- Until now a meal's tombstone did not say who deleted it, and every re-post
-- was refused. That is the safe side for a deletion the person made and the
-- wrong one for a deletion the app reported: an app that lost its read access
-- for a while reported meals as deleted that still exist, and could not bring
-- them back. The audit log tells most of them apart, by the rule 0557 used for
-- the other domains:
--
--   - Each batch wrote its tombstones and then one `nutrition.meals.batch`
--     row with its source and the number it deleted (`details.deleted`). A
--     tombstone of that source is stamped when it lies in the batch's window,
--     the ten minutes up to five seconds past the audit row and after the
--     previous batch of that source, and the window holds exactly as many
--     unstamped tombstones as the batch deleted.
--   - A meal the person deleted has a `nutrition.meals.delete` row that names
--     it. Those are never stamped and never counted.
--
-- Everything the log does not prove stays as it is, refused: a window whose
-- count does not match, a tombstone without an audit row (the log was
-- cleared, or the account restored elsewhere), and the deletions of the
-- Health Connect sync, which writes no audit row. Between a meal missing and
-- a meal the person deleted coming back, the missing one is the smaller harm.
--
-- Of the existing rows only the new column is written; `updated_at` stays. A rerun stamps
-- nothing new.
--
-- Reversibility: dropping the columns and the table restores the previous schema, with
-- every tombstone refused again.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "meal_entries"
        ADD COLUMN IF NOT EXISTS "source_deleted_at" TIMESTAMP(3);
    ALTER TABLE "nutrient_intake_days"
        ADD COLUMN IF NOT EXISTS "computed_at" TIMESTAMPTZ(3);
    CREATE TABLE IF NOT EXISTS "nutrient_day_removals" (
        "user_id" TEXT NOT NULL,
        "day" TEXT NOT NULL,
        "nutrient" TEXT NOT NULL,
        "source" TEXT NOT NULL,
        "computed_at" TIMESTAMPTZ(3) NOT NULL,
        CONSTRAINT "nutrient_day_removals_pkey"
            PRIMARY KEY ("user_id", "day", "nutrient", "source"),
        CONSTRAINT "nutrient_day_removals_user_id_fkey" FOREIGN KEY ("user_id")
            REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TEMP TABLE "meal_open_tombstones" ON COMMIT DROP AS
    SELECT m."id", m."user_id", m."source", m."deleted_at"
    FROM "meal_entries" m
    WHERE m."deleted_at" IS NOT NULL
      AND m."source_deleted_at" IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM "audit_logs" a
          WHERE a."user_id" = m."user_id"
            AND a."action" = 'nutrition.meals.delete'
            AND a."details" LIKE '%"mealId":"' || m."id" || '"%'
      );

    WITH batches AS (
        SELECT a."user_id",
               substring(a."details" from '"source":"([A-Z_]+)"') AS "source",
               substring(a."details" from '"deleted":(\d+)')::int AS "deleted",
               a."created_at",
               lag(a."created_at") OVER (
                   PARTITION BY a."user_id",
                                substring(a."details" from '"source":"([A-Z_]+)"')
                   ORDER BY a."created_at", a."id"
               ) AS "previous_at"
        FROM "audit_logs" a
        WHERE a."action" = 'nutrition.meals.batch'
          AND a."user_id" IS NOT NULL
    ),
    windows AS (
        SELECT "user_id", "source", "deleted",
               GREATEST(
                   "created_at" - interval '10 minutes',
                   COALESCE("previous_at" + interval '5 seconds', '-infinity')
               ) AS "lo",
               "created_at" + interval '5 seconds' AS "hi"
        FROM batches
        WHERE "deleted" > 0
    ),
    proven AS (
        SELECT unnest(array_agg(t."id")) AS "id"
        FROM windows w
        JOIN "meal_open_tombstones" t
          ON t."user_id" = w."user_id"
         AND t."source" = w."source"
         AND t."deleted_at" > w."lo" AND t."deleted_at" <= w."hi"
        GROUP BY w."user_id", w."source", w."lo", w."hi", w."deleted"
        HAVING count(*) = w."deleted"
    )
    UPDATE "meal_entries" m SET "source_deleted_at" = m."deleted_at"
    FROM proven p
    WHERE m."id" = p."id";
END
$migration$;
