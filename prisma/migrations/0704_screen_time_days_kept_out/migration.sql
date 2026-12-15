-- Screen-time day rows written while the person kept the day's screen time
-- out of the Health Connect sync (#1814). The day's SCREEN_TIME figure was
-- dropped, but the row beside it, with its categories and, while the phone's
-- app switch was on, its app names, was still written. From this release the
-- row follows its figure through the rules.
--
-- Removed: a row whose day a HEALTH_CONNECT SCREEN_TIME rule covers (the
-- figure's instant is local noon, as the sync anchors it) and that has no
-- SCREEN_TIME figure for that local day at all, live or deleted. Such a row
-- can only have been written without its figure. A row whose figure was
-- stored before a switch-off is kept: switching a metric off keeps what is
-- stored. Under a range the row also goes when its figure is not live: the
-- range hid that figure for good, and from this release the row goes with it.
--
-- Rerunnable: a second run finds nothing. The table holds one row per
-- account and day, and the lookup into measurements uses its
-- (user, type, time) index.
-- Reversibility: none needed; the rows held data the person had kept out.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH "zone" AS (
        SELECT u."id" AS "user_id",
               CASE
                   WHEN EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z."name" = u."timezone")
                       THEN u."timezone"
                   ELSE 'Europe/Berlin'
               END AS "tz"
          FROM "users" u
         WHERE EXISTS (
             SELECT 1 FROM "sync_exclusions" r
              WHERE r."user_id" = u."id"
                AND r."source" = 'HEALTH_CONNECT'
                AND r."type" = 'SCREEN_TIME')
    ), "kept_out" AS (
        SELECT s."id"
          FROM "screen_time_days" s
          JOIN "zone" z ON z."user_id" = s."user_id"
         WHERE EXISTS (
                   SELECT 1 FROM "sync_exclusions" r
                    WHERE r."user_id" = s."user_id"
                      AND r."source" = 'HEALTH_CONNECT'
                      AND r."type" = 'SCREEN_TIME'
                      AND (r."from_at" IS NULL OR r."from_at" <= (((s."day" + TIME '12:00') AT TIME ZONE z."tz") AT TIME ZONE 'UTC'))
                      AND (r."to_at" IS NULL OR r."to_at" >= (((s."day" + TIME '12:00') AT TIME ZONE z."tz") AT TIME ZONE 'UTC'))
                      -- A switch-off keeps a row with any figure, live or
                      -- deleted; a range hid its figures for good, so only
                      -- a live one keeps the row.
                      AND NOT EXISTS (
                          SELECT 1 FROM "measurements" m
                           WHERE m."user_id" = s."user_id"
                             AND m."type" = 'SCREEN_TIME'
                             AND (r."from_at" IS NULL OR m."deleted_at" IS NULL)
                             AND m."measured_at" >= ((s."day"::timestamp AT TIME ZONE z."tz") AT TIME ZONE 'UTC')
                             AND m."measured_at" < (((s."day" + 1)::timestamp AT TIME ZONE z."tz") AT TIME ZONE 'UTC')))
    )
    DELETE FROM "screen_time_days" WHERE "id" IN (SELECT "id" FROM "kept_out");
END
$migration$;
