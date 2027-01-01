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
-- Each step is its own temporary table with statistics, read by key or in
-- order: a host just restored has no statistics at all, and with hundreds of
-- thousands of deleted readings one guess gone wrong runs past the limit.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    -- The deleted readings nobody has signed yet.
    CREATE TEMP TABLE "stamp_gone" ON COMMIT DROP AS
    SELECT m."id", m."user_id", m."deleted_at", m."external_id" IS NULL AS "freed"
      FROM "measurements" m
     WHERE m."source" = 'HEALTH_CONNECT'
       AND m."deleted_at" IS NOT NULL
       AND m."deleted_by_person_at" IS NULL
       AND m."sync_version" > 1
       AND (   (m."external_id" LIKE 'hc:%' AND m."apple_health_deleted_at" IS NULL)
            OR (m."external_id" IS NULL AND m."apple_health_deleted_at" = m."deleted_at"));
    ANALYZE "stamp_gone";

    CREATE TEMP TABLE "stamp_instants" ON COMMIT DROP AS
    SELECT g."user_id", g."deleted_at", bool_and(g."freed") AS "freed"
      FROM "stamp_gone" g
     GROUP BY g."user_id", g."deleted_at";
    ANALYZE "stamp_instants";

    -- Instants a single delete names.
    CREATE TEMP TABLE "stamp_logged" ON COMMIT DROP AS
    SELECT substring(a."details" FROM '"measurementId":"([^"]+)"') AS "id",
           a."user_id", a."created_at"
      FROM "audit_logs" a
     WHERE a."action" = 'measurement.delete'
       AND a."user_id" IS NOT NULL;
    ANALYZE "stamp_logged";

    CREATE TEMP TABLE "stamp_named" ON COMMIT DROP AS
    SELECT DISTINCT m."user_id", m."deleted_at"
      FROM "stamp_logged" l
      JOIN "measurements" m ON m."id" = l."id" AND m."user_id" = l."user_id"
     WHERE m."source" = 'HEALTH_CONNECT'
       AND m."deleted_at" BETWEEN l."created_at" - interval '10 minutes'
                              AND l."created_at" + interval '1 minute';
    ANALYZE "stamp_named";

    -- What the log says of an account: where it begins, and the last restore.
    CREATE TEMP TABLE "stamp_accounts" ON COMMIT DROP AS
    SELECT u."user_id", f."first_at", r."restored_at"
      FROM (SELECT DISTINCT "user_id" FROM "stamp_instants") u
      LEFT JOIN (
           SELECT a."user_id", min(a."created_at") AS "first_at"
             FROM "audit_logs" a
            GROUP BY a."user_id") f ON f."user_id" = u."user_id"
      LEFT JOIN LATERAL (
           SELECT max(a."created_at") AS "restored_at"
             FROM "audit_logs" a
            WHERE a."action" = 'admin.backups.restore.start'
              AND position(u."user_id" IN a."details") > 0) r ON true;
    ANALYZE "stamp_accounts";

    -- Deletions and bulk entries in one order, so each deletion counts the
    -- entries around it without looking them up.
    CREATE TEMP TABLE "stamp_doubtful" ON COMMIT DROP AS
    SELECT x."user_id", x."at" AS "deleted_at"
      FROM (SELECT t."user_id", t."at", t."bulk_at",
                   count(t."bulk_at") OVER (
                       PARTITION BY t."user_id" ORDER BY t."at"
                       RANGE BETWEEN interval '1 minute' PRECEDING
                                 AND interval '10 minutes' FOLLOWING) AS "bulks"
              FROM (SELECT i."user_id", i."deleted_at" AS "at", NULL::timestamp AS "bulk_at"
                      FROM "stamp_instants" i
                     WHERE NOT i."freed"
                    UNION ALL
                    SELECT a."user_id", a."created_at", a."created_at"
                      FROM "audit_logs" a
                     WHERE a."action" = 'measurement.delete.bulk'
                       AND a."user_id" IS NOT NULL) t) x
      JOIN "stamp_accounts" c ON c."user_id" = x."user_id"
     WHERE x."bulk_at" IS NULL
       AND (   x."bulks" > 0
            OR c."first_at" IS NULL
            OR c."first_at" >= x."at"
            OR c."restored_at" >= x."at");
    ANALYZE "stamp_doubtful";

    CREATE TEMP TABLE "stamp_by_person" ON COMMIT DROP AS
    SELECT g."id"
      FROM "stamp_gone" g
      JOIN "stamp_named" n ON n."user_id" = g."user_id" AND n."deleted_at" = g."deleted_at"
    UNION
    SELECT g."id"
      FROM "stamp_gone" g
      JOIN "stamp_doubtful" d ON d."user_id" = g."user_id" AND d."deleted_at" = g."deleted_at"
     WHERE NOT g."freed";
    ANALYZE "stamp_by_person";

    -- Nights with such a stage, and when the last of them was deleted.
    CREATE TEMP TABLE "stamp_stages" ON COMMIT DROP AS
    SELECT m."id", m."user_id", split_part(m."external_id", ':', 2) AS "record",
           m."created_at", m."deleted_at", m."deleted_by_person_at"
      FROM "measurements" m
     WHERE m."source" = 'HEALTH_CONNECT'
       AND m."type" = 'SLEEP_DURATION'
       AND m."external_id" LIKE 'hc:%';
    ANALYZE "stamp_stages";

    CREATE TEMP TABLE "stamp_nights" ON COMMIT DROP AS
    SELECT s."user_id", s."record", max(s."deleted_at") AS "person_at"
      FROM "stamp_stages" s
      JOIN "stamp_by_person" b ON b."id" = s."id"
     GROUP BY s."user_id", s."record";
    ANALYZE "stamp_nights";

    INSERT INTO "stamp_by_person" ("id")
    SELECT unnest(w."ids")
      FROM (SELECT array_agg(s."id") FILTER (
                       WHERE s."deleted_at" IS NOT NULL
                         AND s."deleted_by_person_at" IS NULL) AS "ids"
              FROM "stamp_stages" s
              JOIN "stamp_nights" n ON n."user_id" = s."user_id" AND n."record" = s."record"
             GROUP BY s."user_id", s."record"
            HAVING NOT bool_or(s."created_at" < n."person_at"
                               AND (s."deleted_at" IS NULL OR s."deleted_at" > n."person_at"))) w;
    ANALYZE "stamp_by_person";

    UPDATE "measurements" m
       SET "deleted_by_person_at" = m."deleted_at",
           "apple_health_deleted_at" = NULL
      FROM (SELECT DISTINCT "id" FROM "stamp_by_person") b
     WHERE m."id" = b."id"
       AND m."deleted_at" IS NOT NULL
       AND m."deleted_by_person_at" IS NULL;
END
$migration$;
