-- Day-month-year with slashes (04/10/2026) as its own date format.
-- DMY keeps its dots. No row changes, and nothing in this file uses the value.
-- IF NOT EXISTS keeps a replay after a lock timeout harmless. Enum values
-- cannot be dropped in PostgreSQL, so there is no down path.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "date_format_preference" ADD VALUE IF NOT EXISTS 'DMY_SLASH' AFTER 'DMY';
END
$migration$;
