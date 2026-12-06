-- Sync exclusions (#1814): per integration, a metric the person switched off
-- or a date range of a metric to ignore. Every measurement write drops a
-- matching reading before it is stored.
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

    CREATE TABLE IF NOT EXISTS "sync_exclusions" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "source" "measurement_source" NOT NULL,
        "type" "measurement_type" NOT NULL,
        "from_at" TIMESTAMP(3),
        "to_at" TIMESTAMP(3),
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "sync_exclusions_pkey" PRIMARY KEY ("id")
    );

    CREATE INDEX IF NOT EXISTS "sync_exclusions_user_id_source_idx" ON "sync_exclusions"("user_id", "source");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_exclusions_user_id_fkey') THEN
        ALTER TABLE "sync_exclusions"
            ADD CONSTRAINT "sync_exclusions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
