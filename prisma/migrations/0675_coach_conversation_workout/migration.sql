-- The workout a Coach conversation was opened from.
--
-- A conversation started from a workout handed the model that workout's
-- figures on its first turn only, so a second question in the same
-- conversation was answered without them. The conversation now keeps the
-- workout's id, and every turn rebuilds the evidence from it.
--
-- One nullable column without a default: no table rewrite, every existing
-- row reads null. No foreign key: each turn re-reads the workout narrowed to
-- the owner, so a deleted workout simply resolves to nothing. The previous
-- image ignores the column after a rollback.
-- Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "coach_conversations"
        ADD COLUMN IF NOT EXISTS "workout_id" TEXT;
END
$migration$;
