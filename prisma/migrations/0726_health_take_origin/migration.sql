-- Whose take is on a row that carries an Apple Health dose id.
--
-- Deleting a dose in Apple Health now removes only a dose Apple Health
-- recorded; one the person recorded in HealthLog keeps its row and loses the
-- id (`src/lib/medications/scheduling/dose-rule.ts`). The rule reads
-- `taken_via`: from this version on a Health record never restamps a take
-- that was there first, so `APPLE_HEALTH` means the take came from Health.
--
-- Older rows cannot all say that. A Health record used to overwrite the time
-- and the origin of a take recorded in HealthLog, so `APPLE_HEALTH` may hide
-- a dose the person had ticked off. It is certain only on a row written at
-- most once after it was created (`sync_version`), when that leaves no room
-- for an earlier take:
--
--   - Health created the row (`source`); or
--   - the server projected it (`REMINDER`), and it carries no idempotency
--     key: the one write since brought the Health id. A Telegram take, the
--     only take that creates a `REMINDER` row by itself, always has a key.
--
-- Every other older row loses the stamp, reads as "origin not on record", and
-- a deletion in Apple Health leaves the dose. A take Health created before
-- 0515, never written since, gets the stamp it lacks.
--
-- Only `taken_via` moves, so nothing goes down the sync feed. A rerun changes
-- nothing on the rows it has seen; on rows written since it could only clear
-- the stamp, the side that keeps a dose.
--
-- Reversibility: a cleared stamp is not restored. An older server reads it
-- for display alone.
--
-- One transaction (the DO block); the statement timeout bounds the backfill.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '10s', true);

    UPDATE "medication_intake_events"
    SET "taken_via" = NULL
    WHERE "taken_via" = 'APPLE_HEALTH'
      AND "external_id" IS NOT NULL
      AND NOT (
          "sync_version" <= 1
          AND (
              "source" = 'APPLE_HEALTH'
              OR ("source" = 'REMINDER' AND "idempotency_key" IS NULL)
          )
      );

    UPDATE "medication_intake_events"
    SET "taken_via" = 'APPLE_HEALTH'
    WHERE "taken_via" IS NULL
      AND "external_id" IS NOT NULL
      AND "source" = 'APPLE_HEALTH'
      AND "sync_version" = 0
      AND "taken_at" IS NOT NULL
      AND NOT "skipped";
END
$migration$;
