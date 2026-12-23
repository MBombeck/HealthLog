-- The admin wipe can take the audit log again.
--
-- 0569 made `audit_logs` append-only for the app's database role and gave the
-- retention sweep, the account deletion and the cycle deletion a function of
-- the owner's each. The two "delete all data" actions were left on a plain
-- DELETE, which the role is refused, so both rolled back whole. One account's
-- wipe goes through `audit_logs_erase_account` like an account deletion. The
-- wipe of every account also has to take the rows that belong to nobody
-- (`user_id` NULL: sign-in attempts for unknown names, rows left by erased
-- accounts), which no per-account function reaches.
--
-- `audit_logs_erase_all` deletes every row, and only while there is an
-- account and every account is marked for deletion; with no account at all
-- the condition would hold vacuously, so it refuses. The admin wipe marks them and takes the marks back in
-- its own transaction. That is the condition `audit_logs_erase_account` has,
-- asked of all accounts, so the role gains no way to thin the log out that it
-- did not have, except for the rows that name no account (those older than
-- six days it could already purge).
--
-- The deletion below is a function body, not work this file runs; the
-- statement bound is there because the guard cannot tell the two apart.
--
-- Reversibility: drop the function. An image from before this one never
-- calls it.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '1min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE OR REPLACE FUNCTION "audit_logs_erase_all"()
    RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $fn$
    DECLARE
        removed integer;
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM "users")
           OR EXISTS (
            SELECT 1 FROM "users" WHERE deletion_requested_at IS NULL
        ) THEN
            RAISE EXCEPTION 'audit_logs_erase_all: an account is not being deleted'
                USING ERRCODE = 'insufficient_privilege';
        END IF;
        DELETE FROM "audit_logs";
        GET DIAGNOSTICS removed = ROW_COUNT;
        RETURN removed;
    END
    $fn$;

    REVOKE ALL ON FUNCTION "audit_logs_erase_all"() FROM PUBLIC;
END
$migration$;
