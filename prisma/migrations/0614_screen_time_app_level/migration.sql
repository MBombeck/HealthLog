-- The app switch of the Android sync's screen time, as its last send stated
-- it (`users.screen_time_app_level`): null before any send. A restore drops
-- the per-app names of the file while it is false, so a backup taken with
-- the switch on cannot bring back what turning it off deleted.
--
-- Additive: one nullable column, no default, no backfill, so Postgres adds it
-- without rewriting the table. Guarded, so a lock-timeout retry runs the file
-- again without a change.
-- Reversibility: dropping the column restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "screen_time_app_level" BOOLEAN;
END
$migration$;
