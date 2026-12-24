-- How a reading came about, as its writer says.
--
-- Health Connect names a record's recording method: typed in by hand,
-- recorded during a session the person started, or taken by a device on its
-- own. The Android sync sends it, and the measurement list shows it beside
-- the reading's origin, so a weight typed into a phone app reads differently
-- from one a scale sent.
--
-- A new enum type and a nullable column without a default: PostgreSQL adds
-- it in the catalogue without rewriting the table, and every existing row
-- reads null ("not said"). The previous image ignores the column after a
-- rollback. Reversibility: drop the column, then the type.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'recording_method') THEN
        CREATE TYPE "recording_method" AS ENUM ('ACTIVE', 'AUTOMATIC', 'MANUAL');
    END IF;

    ALTER TABLE "measurements"
        ADD COLUMN IF NOT EXISTS "recording_method" "recording_method";
END
$migration$;
