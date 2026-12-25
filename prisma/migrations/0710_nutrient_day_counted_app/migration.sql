-- Which app a day's Health Connect nutrient totals were summed from. The
-- totals are derived from one app's meals per day, and the app was dropped at
-- the write; from this release it is kept in `external_source_version`, as
-- `<package>|`, the spelling a Health Connect reading uses.
--
-- The stored days are filled from what was counted, not counted again: a
-- day's app is the one whose live meals add up to the stored amounts, on as
-- many nutrients as any other; of several (two apps mirroring the same
-- meals) the one with the most meals, then the first by name, the rule the
-- total itself is made by. A day no app's meals add up to (its meals were
-- deleted, or another time zone cut the day) stays without one. Amounts are
-- not touched.
--
-- Rerunnable: only rows without an app are filled.
-- Reversibility: UPDATE "nutrient_intake_days" SET "external_source_version"
-- = NULL WHERE "source" = 'HEALTH_CONNECT'.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH "zone" AS (
        SELECT u."id" AS "user_id", u."timezone" AS "tz"
          FROM "users" u
          JOIN pg_timezone_names z ON z."name" = u."timezone"
         WHERE EXISTS (
             SELECT 1 FROM "nutrient_intake_days" n
              WHERE n."user_id" = u."id"
                AND n."source" = 'HEALTH_CONNECT')
    ), "meal" AS (
        SELECT e."id",
               e."user_id",
               to_char((e."occurred_at" AT TIME ZONE 'UTC') AT TIME ZONE z."tz", 'YYYY-MM-DD') AS "day",
               btrim(replace(e."source_app", '|', ' ')) AS "app",
               e."nutrients"
          FROM "meal_entries" e
          JOIN "zone" z ON z."user_id" = e."user_id"
         WHERE e."source" = 'HEALTH_CONNECT'
           AND e."deleted_at" IS NULL
           AND btrim(COALESCE(e."source_app", '')) <> ''
           AND jsonb_typeof(e."nutrients") = 'object'
    ), "meal_count" AS (
        SELECT "user_id", "day", "app", COUNT(*) AS "meals"
          FROM "meal"
         GROUP BY 1, 2, 3
    ), "app_sum" AS (
        SELECT m."user_id", m."day", m."app", n."key" AS "nutrient",
               SUM(CASE WHEN jsonb_typeof(n."value") = 'number' THEN (n."value")::text::double precision ELSE 0 END) AS "amount"
          FROM "meal" m
         CROSS JOIN LATERAL jsonb_each(m."nutrients") n
         GROUP BY 1, 2, 3, 4
    ), "counted" AS (
        SELECT DISTINCT ON (s."user_id", s."day") s."user_id", s."day", s."app"
          FROM "app_sum" s
          JOIN "meal_count" c
            ON c."user_id" = s."user_id" AND c."day" = s."day" AND c."app" = s."app"
          JOIN "nutrient_intake_days" d
            ON d."user_id" = s."user_id"
           AND d."day" = s."day"
           AND d."nutrient" = s."nutrient"
           AND d."source" = 'HEALTH_CONNECT'
           -- Stored to three decimals.
           AND ABS(d."amount" - s."amount") < 0.001
         GROUP BY s."user_id", s."day", s."app", c."meals"
         ORDER BY s."user_id", s."day", COUNT(*) DESC, c."meals" DESC, s."app"
    )
    UPDATE "nutrient_intake_days" d
       SET "external_source_version" = left(c."app", 119) || '|'
      FROM "counted" c
     WHERE d."user_id" = c."user_id"
       AND d."day" = c."day"
       AND d."source" = 'HEALTH_CONNECT'
       AND d."nutrient" <> 'water'
       AND d."external_source_version" IS NULL;
END
$migration$;
