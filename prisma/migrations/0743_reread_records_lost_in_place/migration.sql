-- Readings a sync took back that 0738 could not see (#2358).
--
-- 0738 finds a lost batch by a row deleted within ten seconds of being
-- written. A revised night with the same stages, or a revised single reading,
-- was written days earlier and only updated by that batch, so it has no such
-- row and stayed deleted.
--
-- A sync left no record of its deletions, but a person's deletion did: until
-- `deleted_by_person_at` existed, the two routes a person can delete a
-- reading through each wrote an audit row right after it. So a deletion is
-- the sync's when the log covers its time and holds no such row near it:
--
--   * the log covers it when the account has a row older than the deletion.
--     The retention sweep cuts the log by age, so nothing later is missing.
--     An account restored from a backup since then may carry
--     deletions made on another host: it is left alone;
--   * the bulk route logs a count and no ids, and a blood pressure takes its
--     other half along unnamed, so any such row of the account within ten
--     minutes keeps every reading deleted there. Only ms to seconds lie
--     between the two, the rest is margin;
--   * `sync_version` above 1: the sync raised it, the folds did not.
--
-- In doubt a reading stays deleted. The rest is as in 0738: the record id is
-- given free, the phones are asked to read again, and what Health Connect no
-- longer holds stays away. A rerun finds nothing; `updated_at` stays.
-- Reversibility: none needed; the rows stay deleted.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH gone AS MATERIALIZED (
        SELECT m."id", m."user_id", m."deleted_at"
          FROM "measurements" m
         WHERE m."source" = 'HEALTH_CONNECT'
           AND m."external_id" LIKE 'hc:%'
           AND m."deleted_at" IS NOT NULL
           AND m."deleted_by_person_at" IS NULL
           AND m."apple_health_deleted_at" IS NULL
           AND m."sync_version" > 1
    ), batches AS MATERIALIZED (
        SELECT g."user_id", g."deleted_at"
          FROM (SELECT DISTINCT "user_id", "deleted_at" FROM gone) g
         WHERE EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."user_id" = g."user_id"
                  AND a."created_at" < g."deleted_at")
           AND NOT EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."user_id" = g."user_id"
                  AND a."action" IN ('measurement.delete', 'measurement.delete.bulk')
                  AND a."created_at" BETWEEN g."deleted_at" - interval '10 minutes'
                                         AND g."deleted_at" + interval '10 minutes')
           AND NOT EXISTS (
               SELECT 1 FROM "audit_logs" a
                WHERE a."action" = 'admin.backups.restore.start'
                  AND a."created_at" >= g."deleted_at"
                  AND position(g."user_id" IN a."details") > 0)
    ), released AS (
        UPDATE "measurements" m
           SET "apple_health_deleted_at" = m."deleted_at",
               "external_id" = NULL
          FROM gone g
          JOIN batches b ON b."user_id" = g."user_id" AND b."deleted_at" = g."deleted_at"
         WHERE m."id" = g."id"
        RETURNING m."user_id", m."type"::text AS "type", m."measured_at"
    )
    INSERT INTO "health_connect_rereads" AS r ("user_id", "kind", "asked_at", "from_at")
    SELECT x."user_id", k."kind", date_trunc('milliseconds', now() AT TIME ZONE 'UTC'),
           min(x."measured_at") - interval '1 day'
      FROM released x
      JOIN (VALUES
             ('WEIGHT', 'WeightRecord'),
             ('BODY_FAT', 'BodyFatRecord'),
             ('LEAN_BODY_MASS', 'LeanBodyMassRecord'),
             ('BLOOD_PRESSURE_SYS', 'BloodPressureRecord'),
             ('BLOOD_PRESSURE_DIA', 'BloodPressureRecord'),
             ('RESTING_HEART_RATE', 'RestingHeartRateRecord'),
             ('HRV_RMSSD', 'HeartRateVariabilityRmssdRecord'),
             ('OXYGEN_SATURATION', 'OxygenSaturationRecord'),
             ('RESPIRATORY_RATE', 'RespiratoryRateRecord'),
             ('BLOOD_GLUCOSE', 'BloodGlucoseRecord'),
             ('BODY_TEMPERATURE', 'BodyTemperatureRecord'),
             ('VO2_MAX', 'Vo2MaxRecord'),
             ('PULSE', 'HeartRateRecord'),
             ('SLEEP_DURATION', 'SleepSessionRecord'),
             ('TOTAL_BODY_WATER', 'BodyWaterMassRecord'),
             ('BONE_MASS', 'BoneMassRecord'),
             ('MINDFUL_MINUTES', 'MindfulnessSessionRecord'),
             ('BODY_TEMPERATURE_DEVIATION', 'SkinTemperatureRecord')
           ) AS k("type", "kind") ON k."type" = x."type"
     WHERE EXISTS (
           SELECT 1 FROM "devices" d
            WHERE d."user_id" = x."user_id" AND d."platform" = 'android')
     GROUP BY x."user_id", k."kind"
    ON CONFLICT ("user_id", "kind") DO UPDATE
       SET "asked_at" = EXCLUDED."asked_at",
           "from_at" = CASE
             WHEN r."from_at" IS NULL OR EXCLUDED."from_at" IS NULL THEN NULL
             ELSE LEAST(r."from_at", EXCLUDED."from_at")
           END;
END
$migration$;
