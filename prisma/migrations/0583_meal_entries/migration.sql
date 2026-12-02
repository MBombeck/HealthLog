-- Meal entries (#1116): one row per meal or food a food tracker logged, the
-- detail layer under the nutrient day totals. The name is sealed at rest in a
-- BYTEA column through the shared codec; there is no plaintext twin.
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

    CREATE TABLE IF NOT EXISTS "meal_entries" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "occurred_at" TIMESTAMP(3) NOT NULL,
        "ended_at" TIMESTAMP(3),
        "name_encrypted" BYTEA,
        "meal_type" TEXT NOT NULL DEFAULT 'unknown',
        "source_app" TEXT,
        "source" TEXT NOT NULL,
        "external_id" TEXT NOT NULL,
        "nutrients" JSONB NOT NULL,
        "deleted_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "meal_entries_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "meal_entries_user_id_source_external_id_key" ON "meal_entries"("user_id", "source", "external_id");
    CREATE INDEX IF NOT EXISTS "meal_entries_user_id_occurred_at_idx" ON "meal_entries"("user_id", "occurred_at");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meal_entries_user_id_fkey') THEN
        ALTER TABLE "meal_entries"
            ADD CONSTRAINT "meal_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
