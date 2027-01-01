-- Nights an app on the phone revised, stored by 1.50 and before (#2358).
--
-- A sleep stage is keyed by where it starts. Until this release a revised
-- night kept the stages its new version no longer has beside the new ones and
-- read hours too long. A night sent again now gives them up, but nothing asked
-- for it: 0738 and 0743 look at deleted rows only.
--
-- Such a night shows in one of two ways. Stages were added more than ten
-- seconds after its first ones. Or a stage no longer starts where its id
-- says: a new length was written to the row and its end left where it was.
--
-- The account's phones are asked to read sleep again from the day before the
-- first such night. No reading is touched here. A night the phone does not
-- send stays as it is. A rerun asks nothing: a request made since the newest
-- of these stages that reaches as far back stands.
-- Reversibility: none needed; a request can be deleted.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    WITH nights AS (
        SELECT m."user_id",
               min(m."measured_at") AS "first_end",
               max(m."created_at") AS "newest"
          FROM "measurements" m
         WHERE m."user_id" IN (
               SELECT d."user_id" FROM "devices" d WHERE d."platform" = 'android')
           AND m."type" = 'SLEEP_DURATION'
           AND m."source" = 'HEALTH_CONNECT'
           AND m."deleted_at" IS NULL
           AND m."external_id" LIKE 'hc:%'
         GROUP BY m."user_id", split_part(m."external_id", ':', 2)
        HAVING max(m."created_at") - min(m."created_at") > interval '10 seconds'
            OR bool_or(
               abs(extract(epoch FROM m."measured_at") - m."value" * 60
                   - substring(m."external_id" FROM '^hc:[^:]+:([0-9]{1,15})$')::numeric / 1000
               ) > 60)
    ), wanted AS (
        SELECT n."user_id",
               min(n."first_end") - interval '1 day' AS "from_at",
               max(n."newest") AS "newest"
          FROM nights n
         GROUP BY n."user_id"
    )
    INSERT INTO "health_connect_rereads" AS r ("user_id", "kind", "asked_at", "from_at")
    SELECT w."user_id", 'SleepSessionRecord',
           date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), w."from_at"
      FROM wanted w
     WHERE NOT EXISTS (
           SELECT 1 FROM "health_connect_rereads" q
            WHERE q."user_id" = w."user_id"
              AND q."kind" = 'SleepSessionRecord'
              AND q."asked_at" >= w."newest"
              AND (q."from_at" IS NULL OR q."from_at" <= w."from_at"))
    ON CONFLICT ("user_id", "kind") DO UPDATE
       SET "asked_at" = EXCLUDED."asked_at",
           "from_at" = CASE
             WHEN r."from_at" IS NULL OR EXCLUDED."from_at" IS NULL THEN NULL
             ELSE LEAST(r."from_at", EXCLUDED."from_at")
           END;
END
$migration$;
