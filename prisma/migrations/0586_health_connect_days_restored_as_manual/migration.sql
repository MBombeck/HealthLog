-- Give back to Health Connect the cycle days a restore had written as manual.
--
-- Up to 1.50.2 the cycle restore knew four sources and turned every other one
-- into MANUAL. A Health Connect day restored that way was the person's own
-- from then on: the sync and the export import never wrote it again, and a
-- deletion on the phone no longer reached it.
--
-- No writer makes a manual day that carries a Health Connect record id, nor
-- one whose deletion the phone reported, so either mark names exactly those
-- rows. A day the person changes after this version loses the record id
-- (`claimHealthConnectDay`), so the marks stay unambiguous, and the restore
-- applies the same rule to a file that already carries the wrong source
-- (`restoredDaySource`).
--
-- `sync_version` and `updated_at` move, so paired phones see the correction.
-- The NOT EXISTS keeps clear of the `(user_id, source, external_id)` unique
-- when the record has since written another day. A second run finds nothing.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    UPDATE "cycle_day_logs" AS d
       SET "source" = 'HEALTH_CONNECT',
           "sync_version" = d."sync_version" + 1,
           "updated_at" = CURRENT_TIMESTAMP
     WHERE d."source" = 'MANUAL'
       AND (
            d."external_id" LIKE 'hc:%'
         OR d."external_id" LIKE 'hccycle:%'
         OR (
                d."deleted_at" IS NOT NULL
            AND d."deleted_at" = d."apple_health_deleted_at"
         )
       )
       AND NOT EXISTS (
         SELECT 1
           FROM "cycle_day_logs" AS other
          WHERE other."user_id" = d."user_id"
            AND other."source" = 'HEALTH_CONNECT'
            AND other."external_id" = d."external_id"
       );
END
$migration$;
