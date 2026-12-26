-- `cycle_profiles.data_deleted_at`: when the person last deleted all cycle
-- data. The rows are deleted without tombstones, so this instant is what a
-- later sync is held against. `data_deletion_mark` is the same event as a
-- value that rises with every deletion, for a client whose request got no
-- clear answer.
--
-- Rerunnable: the columns are guarded. Nullable without a default: no rewrite.
-- Reversibility: drop the columns.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "cycle_profiles" ADD COLUMN IF NOT EXISTS "data_deleted_at" TIMESTAMP(3);
    ALTER TABLE "cycle_profiles" ADD COLUMN IF NOT EXISTS "data_deletion_mark" TIMESTAMP(3);
END
$migration$;
