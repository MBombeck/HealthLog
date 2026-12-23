-- Who made a clinician share link, and the links a handover left open.
--
-- A guardian can make a share link for a managed profile. The other links a
-- guardian makes name their creator and end when the profile is handed over;
-- this one did neither. The column is nullable: a link from before this
-- release has no known creator and stays NULL. It is a plain id without a
-- foreign key, so an account that is deleted later is still recognised as the
-- creator and its link is refused.
--
-- The repair ends the links that are still open on a profile its own person
-- has taken over, when they were made before that moment. Links the person
-- made afterwards, and links of every other account, are not touched. Running
-- it again changes nothing.
--
-- Reversible: the column is ignored by an older image; a revoked link stays
-- revoked, and its owner makes a new one.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TABLE "clinician_share_links"
        ADD COLUMN IF NOT EXISTS "created_by_id" TEXT;
    CREATE INDEX IF NOT EXISTS "clinician_share_links_created_by_id_idx"
        ON "clinician_share_links" ("created_by_id");
END
$migration$;

-- Driven from the claimed handovers (few rows) into the links by the existing
-- (user_id, created_at) index, so the size of the link table does not matter.
UPDATE "clinician_share_links" AS link
SET "revoked_at" = (now() AT TIME ZONE 'UTC')
FROM (
    SELECT "profile_id", max("used_at") AS "claimed_at"
    FROM "managed_profile_handovers"
    WHERE "used_at" IS NOT NULL
    GROUP BY "profile_id"
) AS handover
WHERE link."user_id" = handover."profile_id"
  AND link."created_at" <= handover."claimed_at"
  AND link."revoked_at" IS NULL
  AND link."expires_at" > (now() AT TIME ZONE 'UTC');
