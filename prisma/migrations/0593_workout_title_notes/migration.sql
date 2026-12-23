-- A workout's own title and note, sealed like every free-text note.
--
-- The app that recorded a session may name it ("Morning run") and carry a
-- note the person wrote on it. Health Connect hands both over; the Android
-- sync sends them and the workout detail shows them. Both columns hold
-- AES-256-GCM ciphertext.
--
-- Nullable columns without a default: no table rewrite, every existing row
-- reads null. The previous image ignores them after a rollback.
-- Reversibility: drop the two columns.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "workouts"
        ADD COLUMN IF NOT EXISTS "title_encrypted" BYTEA,
        ADD COLUMN IF NOT EXISTS "notes_encrypted" BYTEA;
END
$migration$;
