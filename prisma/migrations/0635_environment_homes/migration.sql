-- Several saved homes, one active, and the home each day counted for (#1759).
--
-- Two tables and one column. `environment_homes` holds the saved homes,
-- `environment_home_days` the home that counted for a UTC day, written when a
-- home is activated, and `users.environment_active_home_id` names the active
-- one. The existing `home_*` columns stay as the active home's location, zone
-- and activation instant.
--
-- Every account that has a home today gets it as its first saved home, made
-- active. The sealed location is copied byte for byte: it is sealed under the
-- same associated data in all three places, so no key is needed here. An
-- account whose home carries an effective-from instant also gets the day row
-- for that instant, which is the rule the resolver applied until now (the home
-- counts from `home_since` on, never before). An account without that instant
-- gets no day row, and its home keeps resolving no day, as before.
--
-- Rerunnable: the tables, the column and the keys are guarded, and the copy
-- only touches accounts that have no saved home yet.
-- Reversibility: dropping the two tables and the column restores the previous
-- schema; the `home_*` columns were never changed.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "environment_homes" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "location_encrypted" BYTEA NOT NULL,
        "timezone" TEXT NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "environment_homes_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX IF NOT EXISTS "environment_homes_user_id_idx" ON "environment_homes"("user_id");

    CREATE TABLE IF NOT EXISTS "environment_home_days" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "date" TEXT NOT NULL,
        "home_id" TEXT,
        "location_encrypted" BYTEA NOT NULL,
        "timezone" TEXT NOT NULL,
        "activated_at" TIMESTAMP(3) NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "environment_home_days_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "environment_home_days_user_id_date_key" ON "environment_home_days"("user_id", "date");
    CREATE INDEX IF NOT EXISTS "environment_home_days_home_id_idx" ON "environment_home_days"("home_id");

    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "environment_active_home_id" TEXT;
    -- The foreign key's leading index, so removing a saved home does not scan
    -- the users table for the SET NULL.
    CREATE INDEX IF NOT EXISTS "users_environment_active_home_id_idx" ON "users"("environment_active_home_id");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'environment_homes_user_id_fkey') THEN
        ALTER TABLE "environment_homes"
            ADD CONSTRAINT "environment_homes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'environment_home_days_user_id_fkey') THEN
        ALTER TABLE "environment_home_days"
            ADD CONSTRAINT "environment_home_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'environment_home_days_home_id_fkey') THEN
        ALTER TABLE "environment_home_days"
            ADD CONSTRAINT "environment_home_days_home_id_fkey" FOREIGN KEY ("home_id") REFERENCES "environment_homes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_environment_active_home_id_fkey') THEN
        ALTER TABLE "users"
            ADD CONSTRAINT "users_environment_active_home_id_fkey" FOREIGN KEY ("environment_active_home_id") REFERENCES "environment_homes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;

    -- The current home becomes the first saved home, made active.
    INSERT INTO "environment_homes" ("id", "user_id", "location_encrypted", "timezone", "created_at", "updated_at")
    SELECT 'envh_' || md5(u."id" || clock_timestamp()::text || random()::text),
           u."id",
           u."home_location_encrypted",
           COALESCE(u."home_timezone", u."timezone"),
           COALESCE(u."home_since", CURRENT_TIMESTAMP),
           CURRENT_TIMESTAMP
    FROM "users" u
    WHERE u."home_location_encrypted" IS NOT NULL
      AND octet_length(u."home_location_encrypted") > 0
      AND NOT EXISTS (SELECT 1 FROM "environment_homes" h WHERE h."user_id" = u."id");

    UPDATE "users" u
    SET "environment_active_home_id" = h."id"
    FROM "environment_homes" h
    WHERE h."user_id" = u."id"
      AND u."environment_active_home_id" IS NULL
      AND u."home_location_encrypted" IS NOT NULL
      AND h."location_encrypted" = u."home_location_encrypted";

    -- The day it became effective, under the rule the resolver kept so far.
    INSERT INTO "environment_home_days" ("id", "user_id", "date", "home_id", "location_encrypted", "timezone", "activated_at", "created_at", "updated_at")
    SELECT 'envhd_' || md5(u."id" || clock_timestamp()::text || random()::text),
           u."id",
           -- The column is a naive UTC timestamp, so formatting it directly
           -- gives the UTC day whatever the session zone is.
           to_char(u."home_since", 'YYYY-MM-DD'),
           h."id",
           h."location_encrypted",
           h."timezone",
           u."home_since",
           CURRENT_TIMESTAMP,
           CURRENT_TIMESTAMP
    FROM "users" u
    JOIN "environment_homes" h ON h."id" = u."environment_active_home_id"
    WHERE u."home_since" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "environment_home_days" d WHERE d."user_id" = u."id");
END
$migration$;
