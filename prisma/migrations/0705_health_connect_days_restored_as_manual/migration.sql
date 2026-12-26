-- Give each cycle day Health Connect wrote to whom it belongs.
--
-- Two defects up to 1.50 left days under the wrong owner:
--
--   * The cycle restore knew four sources and turned every other one into
--     MANUAL. A Health Connect day restored that way was locked out of the
--     sync: neither a changed record nor a deletion on the phone reached it.
--   * A Health Connect day the person had edited stayed Health Connect's, so
--     the next send wrote its flow back and a deletion on the phone took the
--     person's note and symptoms along.
--
-- A manual day that was Health Connect's carries one of three marks: the
-- record's id, the id of a detail record behind one of its fields
-- (`hc_record_refs`, from 0591 on), or a deletion the phone reported. Editing such a day did not
-- remove its id, so the marks alone do not say that nobody touched it since.
-- The first statement therefore looks for the person's hand before anything is
-- given back:
--
--   * Content Health Connect did not write. Up to 1.50 it wrote a day's flow
--     and nothing else. A server on a nightly image may already have detail
--     records; the day names each field one of them filled
--     (`<field>:<record id>`), and only the other fields speak for the person.
--   * An entry in the audit log that names the day as edited. It is what tells
--     a corrected flow apart.
--
-- What stays undecided: a flow corrected longer ago than the audit log is kept
-- (365 days) or through the one-tap period start, whose audit entry does not
-- name the day, and fields sealed in `sensitive_encrypted`, which SQL cannot
-- read. Such a day follows its marks. In doubt the other way (a form saved
-- unchanged) the day goes to the person: they lose the phone's later
-- corrections to a past day, not an entry of their own.
--
-- `sync_version` and `updated_at` move, so paired phones see the correction.
-- From this version on a changed day loses its record id at once
-- (`claimChangedDay`), and the restore applies this rule to a file that
-- carries the wrong owner (`restoredDayOwners`). A second run finds nothing.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    -- The person's, whichever source it stands under.
    UPDATE "cycle_day_logs" AS d
       SET "source" = 'MANUAL',
           "external_id" = NULL,
           "hc_record_refs" = ARRAY[]::TEXT[],
           "sync_version" = d."sync_version" + 1,
           "updated_at" = CURRENT_TIMESTAMP
     WHERE d."deleted_at" IS NULL
       AND (
            d."source" = 'HEALTH_CONNECT'
         OR (
                d."source" = 'MANUAL'
            AND (
                 d."external_id" LIKE 'hc:%'
              OR d."external_id" LIKE 'hccycle:%'
              OR cardinality(d."hc_record_refs") > 0
            )
         )
       )
       AND (
            d."notes_encrypted" IS NOT NULL
         OR EXISTS (
              SELECT 1
                FROM "cycle_symptom_links" AS l
               WHERE l."day_log_id" = d."id"
                 AND l."source" <> 'HEALTH_CONNECT'
            )
         OR d."temperature_excluded"
         OR d."cervix_position" IS NOT NULL
         OR d."cervix_firmness" IS NOT NULL
         OR d."cervix_opening" IS NOT NULL
         OR d."pregnancy_test" IS NOT NULL
         OR d."progesterone_test" IS NOT NULL
         OR d."contraceptive" IS NOT NULL
         OR (
                d."intermenstrual_bleeding"
            AND NOT EXISTS (SELECT 1 FROM unnest(d."hc_record_refs") AS r WHERE r LIKE 'intermenstrualBleeding:%')
         )
         OR (
                d."basal_body_temp_c" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM unnest(d."hc_record_refs") AS r WHERE r LIKE 'basalBodyTempC:%')
         )
         OR (
                d."ovulation_test" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM unnest(d."hc_record_refs") AS r WHERE r LIKE 'ovulationTest:%')
         )
         OR (
                d."cervical_mucus" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM unnest(d."hc_record_refs") AS r WHERE r LIKE 'cervicalMucus:%')
         )
         OR (
                (d."sexual_activity" OR d."protected_sex" IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM unnest(d."hc_record_refs") AS r WHERE r LIKE 'sexualActivity:%')
         )
         OR d."id" IN (
              SELECT substring(a."details" FROM '"dayLogId":"([^"]+)"')
                FROM "audit_logs" AS a
               WHERE a."action" IN ('cycle.day-log.update', 'cycle.day-log.upsert')
            )
       );

    -- A record that moved to another day since: the day it left cannot take
    -- the id back beside the day that holds it now
    -- (`(user_id, source, external_id)` is unique).
    UPDATE "cycle_day_logs" AS d
       SET "external_id" = NULL,
           "sync_version" = d."sync_version" + 1,
           "updated_at" = CURRENT_TIMESTAMP
     WHERE d."source" = 'MANUAL'
       AND (
            d."external_id" LIKE 'hc:%'
         OR d."external_id" LIKE 'hccycle:%'
       )
       AND EXISTS (
         SELECT 1
           FROM "cycle_day_logs" AS other
          WHERE other."user_id" = d."user_id"
            AND other."source" = 'HEALTH_CONNECT'
            AND other."external_id" = d."external_id"
       );

    -- The rest of the marked days: back to Health Connect.
    UPDATE "cycle_day_logs" AS d
       SET "source" = 'HEALTH_CONNECT',
           "sync_version" = d."sync_version" + 1,
           "updated_at" = CURRENT_TIMESTAMP
     WHERE d."source" = 'MANUAL'
       AND (
            d."external_id" LIKE 'hc:%'
         OR d."external_id" LIKE 'hccycle:%'
         OR cardinality(d."hc_record_refs") > 0
         OR (
                d."deleted_at" IS NOT NULL
            AND d."deleted_at" = d."apple_health_deleted_at"
         )
       );
END
$migration$;
