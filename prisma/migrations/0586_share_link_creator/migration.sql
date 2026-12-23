-- Who made a clinician share link, and the links that should have ended.
--
-- Since 1.50.0 a guardian can make a share link for a managed profile. The
-- other links a guardian makes name their creator and end with the guardian's
-- access; this one did neither, so it stayed open after a handover and after
-- a guardian was removed.
--
-- The column is a plain id without a foreign key: an account that is deleted
-- later is still recognised as the creator, and its link is refused.
--
-- The three statements after it only look at links that can still be opened.
--
-- 1. The creator is read from the audit log. Making a link writes
--    `share-link.create` under the record, with the link's id, and names the
--    guardian as the actor when one made it. Every read then checks a
--    guardian's link against their access, so a link of somebody who was
--    removed before this update is refused from here on, and the link of a
--    guardian who stays keeps working.
-- 2. A profile that its own person has taken over: links from before that
--    moment end, whoever made them. Links the person made since stay.
-- 3. A link on a profile that is still managed whose creator is not in the
--    audit log ends. Nobody can say it is not a former guardian's: a grant
--    that ended would show it, but the grant of a deleted account is gone
--    with the account. The row is missing only when the retention is set
--    shorter than the link's age or when the request failed before anybody
--    got to see the link, and a guardian makes a new one in a minute. The
--    app refuses such a link as well.
--
-- An ordinary account loses nothing: a link of unknown origin there is the
-- owner's own and stays open. Running this again changes nothing.
--
-- Reversible: an older image ignores the column; a revoked link stays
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

-- The audit rows are found by the (user_id, action, created_at) index, per
-- link that is still open. The id is matched as text, so an odd row cannot
-- fail the cast to JSON and with it the update.
UPDATE "clinician_share_links" AS link
SET "created_by_id" = COALESCE(entry."actor_user_id", entry."user_id")
FROM "audit_logs" AS entry
WHERE link."created_by_id" IS NULL
  AND link."revoked_at" IS NULL
  AND link."expires_at" > (now() AT TIME ZONE 'UTC')
  AND entry."user_id" = link."user_id"
  AND entry."action" = 'share-link.create'
  AND strpos(entry."details", '"shareLinkId":"' || link."id" || '"') > 0;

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

UPDATE "clinician_share_links" AS link
SET "revoked_at" = (now() AT TIME ZONE 'UTC')
FROM "users" AS profile
WHERE profile."id" = link."user_id"
  AND profile."managed_profile_at" IS NOT NULL
  AND link."created_by_id" IS NULL
  AND link."revoked_at" IS NULL
  AND link."expires_at" > (now() AT TIME ZONE 'UTC');
