-- Workout tombstones (#1815): the key of every workout the person deleted in
-- HealthLog, so a later sync of the same workout from any source is dropped
-- instead of written back. The workout row itself is still removed outright.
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

    CREATE TABLE IF NOT EXISTS "workout_tombstones" (
        "user_id" TEXT NOT NULL,
        "source" "measurement_source" NOT NULL,
        "external_id" TEXT NOT NULL,
        "session_key" TEXT,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "workout_tombstones_pkey" PRIMARY KEY ("user_id", "source", "external_id")
    );

    CREATE INDEX IF NOT EXISTS "workout_tombstones_user_id_session_key_idx" ON "workout_tombstones"("user_id", "session_key");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workout_tombstones_user_id_fkey') THEN
        ALTER TABLE "workout_tombstones"
            ADD CONSTRAINT "workout_tombstones_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
