-- Several Android phones on one account, and asking a phone to read again.
--
-- `health_connect_phone_figures` keeps what each phone counted for a day, so
-- the shown figure can be the largest instead of the last sent. The day
-- totals already stored are given to the phone that can have written them:
-- paired before the row was last written and heard from since; of several,
-- the one paired first. A total no phone can have written (an export import
-- from before) stays without one, and the next phone to send that day
-- replaces it. `screen_time_days.device_id` names the phone a day came from,
-- filled the same way, and `devices.screen_time_app_level` its app switch,
-- taken over from the account for the phones already paired.
--
-- `health_connect_rereads` holds what the phones are asked to read again.
-- The one request made here: meals, for an account that already has meals
-- from Health Connect. Five nutrients the app has always sent (chloride,
-- folic acid, trans fat, unsaturated fat, the energy from fat) were dropped
-- until this release, and the phone sends a stored meal again only when
-- asked. Only an app that knows the request acts on it, and a meal sent
-- again updates its row.
--
-- Rerunnable: every object is guarded, the fills touch only what is unset.
-- Nullable columns without a default rewrite nothing.
-- Reversibility: drop the two tables and the two columns.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "health_connect_phone_figures" (
        "user_id" TEXT NOT NULL,
        "figure" TEXT NOT NULL,
        "slot" TEXT NOT NULL,
        "device_id" TEXT NOT NULL,
        "model" TEXT,
        "amount" DOUBLE PRECISION NOT NULL,
        "computed_at" TIMESTAMP(3),

        CONSTRAINT "health_connect_phone_figures_pkey" PRIMARY KEY ("user_id", "figure", "slot", "device_id"),
        CONSTRAINT "health_connect_phone_figures_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE TABLE IF NOT EXISTS "health_connect_rereads" (
        "user_id" TEXT NOT NULL,
        "kind" TEXT NOT NULL,
        "asked_at" TIMESTAMP(3) NOT NULL,
        "from_at" TIMESTAMP(3),

        CONSTRAINT "health_connect_rereads_pkey" PRIMARY KEY ("user_id", "kind"),
        CONSTRAINT "health_connect_rereads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
    );

    ALTER TABLE "screen_time_days" ADD COLUMN IF NOT EXISTS "device_id" TEXT;
    ALTER TABLE "devices" ADD COLUMN IF NOT EXISTS "screen_time_app_level" BOOLEAN;

    UPDATE "devices" d
       SET "screen_time_app_level" = u."screen_time_app_level"
      FROM "users" u
     WHERE u."id" = d."user_id"
       AND d."platform" = 'android'
       AND d."screen_time_app_level" IS NULL
       AND u."screen_time_app_level" IS NOT NULL;

    INSERT INTO "health_connect_phone_figures"
           ("user_id", "figure", "slot", "device_id", "model", "amount", "computed_at")
    SELECT DISTINCT ON (s."user_id", s."figure", s."slot")
           s."user_id", s."figure", s."slot", d."id", d."model", s."amount", s."computed_at"
      FROM (
          SELECT m."user_id",
                 m."type"::text AS "figure",
                 right(m."external_id", 10) AS "slot",
                 m."value" AS "amount",
                 m."stats_computed_at" AS "computed_at",
                 m."updated_at"
            FROM "measurements" m
           WHERE m."user_id" IN (
                 SELECT "user_id" FROM "devices" WHERE "platform" = 'android')
             AND m."type" IN (
                 'ACTIVITY_STEPS', 'ACTIVE_ENERGY_BURNED', 'BASAL_ENERGY_BURNED',
                 'WALKING_RUNNING_DISTANCE', 'FLIGHTS_CLIMBED', 'WHEELCHAIR_PUSHES',
                 'SCREEN_TIME', 'SCREEN_TIME_EVENING', 'PHONE_UNLOCKS')
             AND m."source" = 'HEALTH_CONNECT'
             AND m."deleted_at" IS NULL
             AND m."external_id" ~ '^stats:.*:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          UNION ALL
          SELECT n."user_id", 'water', n."day", n."amount", NULL::timestamp, n."updated_at"
            FROM "nutrient_intake_days" n
           WHERE n."source" = 'HEALTH_CONNECT'
             AND n."nutrient" = 'water'
      ) s
      JOIN "devices" d
        ON d."user_id" = s."user_id"
       AND d."platform" = 'android'
       AND d."created_at" <= s."updated_at"
       AND d."last_seen" >= s."updated_at"
     ORDER BY s."user_id", s."figure", s."slot", d."created_at"
    ON CONFLICT DO NOTHING;

    UPDATE "screen_time_days" t
       SET "device_id" = f."device_id"
      FROM "health_connect_phone_figures" f
     WHERE f."user_id" = t."user_id"
       AND f."figure" = 'SCREEN_TIME'
       AND f."slot" = to_char(t."day", 'YYYY-MM-DD')
       AND t."device_id" IS NULL;

    INSERT INTO "health_connect_rereads" ("user_id", "kind", "asked_at", "from_at")
    SELECT DISTINCT e."user_id", 'NutritionRecord', date_trunc('milliseconds', now() AT TIME ZONE 'UTC'), NULL::timestamp
      FROM "meal_entries" e
     WHERE e."source" = 'HEALTH_CONNECT'
       AND EXISTS (
           SELECT 1 FROM "devices" d
            WHERE d."user_id" = e."user_id" AND d."platform" = 'android')
    ON CONFLICT ("user_id", "kind") DO NOTHING;
END
$migration$;
