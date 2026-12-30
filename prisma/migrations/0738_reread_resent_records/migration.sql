-- Readings a sync wrote and deleted again in the same batch (#2358).
--
-- An app that revises a Health Connect record deletes it and writes it again
-- under the same id. Until this release a batch wrote the record first and
-- deleted it last, so the revised night, heart rate or HRV was gone.
--
-- Such a batch is found by a row deleted within ten seconds of being
-- written. Every row deleted at that same instant went with the same report
-- of Health Connect: it is marked as deleted at the source and gives its
-- record id free, so the record can land again. The account's phones are
-- asked to read those record types again from the day before the oldest one.
-- A phone sends only what Health Connect still holds, so what was really
-- deleted there stays away. Only an app that knows the request acts on it.
--
-- Nothing comes back by this file alone, and `updated_at` stays. A rerun finds
-- nothing: the rows it marked no longer match.
-- Reversibility: none needed; the rows stay deleted.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH gone AS (
        SELECT m."id", m."user_id", m."type", m."measured_at", m."deleted_at", m."created_at"
          FROM "measurements" m
         WHERE m."source" = 'HEALTH_CONNECT'
           AND m."external_id" LIKE 'hc:%'
           AND m."deleted_at" IS NOT NULL
           AND m."deleted_by_person_at" IS NULL
           AND m."apple_health_deleted_at" IS NULL
    ), batches AS (
        SELECT DISTINCT g."user_id", g."deleted_at"
          FROM gone g
         WHERE g."deleted_at" BETWEEN g."created_at" AND g."created_at" + interval '10 seconds'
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
