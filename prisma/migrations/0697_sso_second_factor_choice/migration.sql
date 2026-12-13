-- Whether a single sign-on sign-in still asks for the account's own second
-- factor (`APP`) or relies on the identity provider's (`PROVIDER`), and when
-- the one-time question was first shown. Both start empty: every account
-- keeps today's behaviour until it chooses, with a fresh factor proof.
--
-- Rerunnable: the type and both columns are guarded. Nullable columns without
-- a default rewrite nothing, so the lock is held only for the catalogue change.
-- Reversibility: dropping the two columns and the type restores the previous
-- schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'sso_second_factor') THEN
        CREATE TYPE "sso_second_factor" AS ENUM ('APP', 'PROVIDER');
    END IF;

    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sso_second_factor" "sso_second_factor";
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sso_second_factor_asked_at" TIMESTAMP(3);
END
$migration$;
