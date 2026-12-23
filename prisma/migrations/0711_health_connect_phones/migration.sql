-- Several Android phones on one account, and asking a phone to read again.
--
-- `health_connect_phone_figures` keeps what each phone counted for a day or
-- an hour, so the shown figure can be the largest instead of the last sent.
-- It starts empty: a figure stored before a phone was paired counts as
-- another phone's, and every other day fills in as the phones send it.
-- `screen_time_days.device_id` names the phone a day came from, and
-- `devices.screen_time_app_level` its app switch, taken over from the
-- account for the phones already paired.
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
