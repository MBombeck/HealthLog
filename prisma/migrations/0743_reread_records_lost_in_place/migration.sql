-- Readings a sync took back that 0738 could not see (#2358).
--
-- 0738 finds a lost batch by a row deleted within ten seconds of being
-- written. A revised night with the same stages, or a revised single reading,
-- was written days earlier and only updated by that batch, so it has no such
-- row and stayed deleted.
--
-- 0732 has stamped every reading a person deleted, and every one the audit
-- log cannot speak for, so what is left without a stamp a sync took back. A
-- reading with `sync_version` 1 was deleted by a fold, not a sync.
--
-- The rest is as in 0738: the record id is given free, the phones are asked
-- to read again, and what Health Connect no longer holds stays away. A rerun
-- finds nothing; `updated_at` stays.
-- Reversibility: none needed; the rows stay deleted.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH released AS (
        UPDATE "measurements" m
           SET "apple_health_deleted_at" = m."deleted_at",
               "external_id" = NULL
         WHERE m."source" = 'HEALTH_CONNECT'
           AND m."external_id" LIKE 'hc:%'
           AND m."deleted_at" IS NOT NULL
           AND m."deleted_by_person_at" IS NULL
           AND m."apple_health_deleted_at" IS NULL
           AND m."sync_version" > 1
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
