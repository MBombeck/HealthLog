-- `measurements.replaced_by_direct_at`: set on the Apple Health copy of a
-- reading a direct integration holds. The copy stays as a tombstone, so it can
-- stand in again once the person ignores that range of the integration.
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
    ALTER TABLE "measurements" ADD COLUMN IF NOT EXISTS "replaced_by_direct_at" TIMESTAMP(3);
END
$migration$;
