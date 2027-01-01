-- Health Connect readings a person deleted before `deleted_by_person_at`
-- (0606) existed get that stamp, so nothing below brings them back: 0738 and
-- 0743 free what a sync lost (#2358) and take a stamped row for final.
--
-- A sync left no record of its deletions; a person's wrote an audit row right
-- after it. Stamped is:
--
--   * `measurement.delete`: the reading it names, and what went in the same
--     instant (the other half of a blood pressure);
--   * `measurement.delete.bulk`, which logs a count and no ids: every reading
--     deleted in the ten minutes before it. Only ms to seconds lie between
--     the two, the rest is margin;
--   * where the log cannot say: no row of the account older than the deletion
--     (the retention sweep cuts by age, so one older row means nothing later
--     is missing), or a backup restored into the account since, which may
--     carry deletions made on another host;
--   * a whole night. A stage that arrived after the person deleted the night
--     belongs to it. A night of which other stages outlived the deletion was
--     not deleted whole, and only the named stages are stamped.
--
-- In doubt a reading is stamped: it stays deleted, as it is now. A reading
-- with `sync_version` 1 was deleted by a fold, never by a person.
--
-- The number lies before 0738 on purpose: a host coming from 1.50 runs this
-- first. One that has run 0738 runs it afterwards; there a reading named in
-- the log that 0738 freed, and no phone has sent again, is taken back too.
-- A rerun changes nothing; `updated_at` stays.
-- Reversibility: none needed; the rows stay deleted.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH gone AS MATERIALIZED (
        SELECT m."id", m."user_id", m."deleted_at", m."external_id" IS NULL AS "freed"
          FROM "measurements" m
         WHERE m."source" = 'HEALTH_CONNECT'
           AND m."deleted_at" IS NOT NULL
           AND m."deleted_by_person_at" IS NULL
           AND m."sync_version" > 1
           AND (   (m."external_id" LIKE 'hc:%' AND m."apple_health_deleted_at" IS NULL)
                OR (m."external_id" IS NULL AND m."apple_health_deleted_at" = m."deleted_at"))
    ), named AS MATERIALIZED (
        SELECT DISTINCT m."user_id", m."deleted_at"
          FROM "audit_logs" a
          JOIN "measurements" m
            ON m."id" = substring(a."details" FROM '"measurementId":"([^"]+)"')
           AND m."user_id" = a."user_id"
         WHERE a."action" = 'measurement.delete'
           AND m."source" = 'HEALTH_CONNECT'
           AND m."deleted_at" BETWEEN a."created_at" - interval '10 minutes'
                                  AND a."created_at" + interval '1 minute'
    ), doubtful AS MATERIALIZED (
        SELECT g."user_id", g."deleted_at"
          FROM (SELECT DISTINCT "user_id", "deleted_at" FROM gone WHERE NOT "freed") g
         WHERE EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."user_id" = g."user_id"
                  AND a."action" = 'measurement.delete.bulk'
                  AND a."created_at" BETWEEN g."deleted_at" - interval '1 minute'
                                         AND g."deleted_at" + interval '10 minutes')
            OR NOT EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."user_id" = g."user_id"
                  AND a."created_at" < g."deleted_at")
            OR EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."action" = 'admin.backups.restore.start'
                  AND a."created_at" >= g."deleted_at"
                  AND position(g."user_id" IN a."details") > 0)
    ), by_person AS MATERIALIZED (
        SELECT g."id"
          FROM gone g
          JOIN named n ON n."user_id" = g."user_id" AND n."deleted_at" = g."deleted_at"
        UNION
        SELECT g."id"
          FROM gone g
          JOIN doubtful d ON d."user_id" = g."user_id" AND d."deleted_at" = g."deleted_at"
         WHERE NOT g."freed"
    ), stages AS (
        SELECT m."id", m."user_id", m."created_at", m."deleted_at",
               split_part(m."external_id", ':', 2) AS "record",
               max(m."deleted_at") FILTER (WHERE b."id" IS NOT NULL) OVER (
                   PARTITION BY m."user_id", split_part(m."external_id", ':', 2)
               ) AS "person_at"
          FROM "measurements" m
          LEFT JOIN by_person b ON b."id" = m."id"
         WHERE m."source" = 'HEALTH_CONNECT'
           AND m."type" = 'SLEEP_DURATION'
           AND m."external_id" LIKE 'hc:%'
    ), nights AS (
        SELECT s."user_id", s."record"
          FROM stages s
         WHERE s."person_at" IS NOT NULL
         GROUP BY s."user_id", s."record"
        HAVING NOT bool_or(s."created_at" < s."person_at"
                           AND (s."deleted_at" IS NULL OR s."deleted_at" > s."person_at"))
    )
    UPDATE "measurements" m
       SET "deleted_by_person_at" = m."deleted_at",
           "apple_health_deleted_at" = NULL
     WHERE m."deleted_at" IS NOT NULL
       AND m."deleted_by_person_at" IS NULL
       AND m."id" IN (
           SELECT "id" FROM by_person
           UNION
           SELECT s."id"
             FROM stages s
             JOIN nights n ON n."user_id" = s."user_id" AND n."record" = s."record");
END
$migration$;
