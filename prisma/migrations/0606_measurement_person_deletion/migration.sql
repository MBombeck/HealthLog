-- Who deleted a reading (#1815, #1814): `deleted_by_person_at` equals
-- `deleted_at` while a deletion made by the person in HealthLog stands. Every
-- sync that would otherwise write a tombstoned reading back (a provider's
-- re-read or re-score) leaves such a row deleted.
--
-- Additive: one nullable column, no default, no backfill, so Postgres adds it
-- without rewriting the table. Rows deleted before this release carry no
-- stamp and keep their old behaviour. Guarded, so a lock-timeout retry runs
-- the file again without a change.
-- Reversibility: dropping the column restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TABLE "measurements" ADD COLUMN IF NOT EXISTS "deleted_by_person_at" TIMESTAMP(3);
END
$migration$;
