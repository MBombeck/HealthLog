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
--    guardian as the actor when one made it.
-- 2. A profile that its own person has taken over: links from before that
--    moment end, whoever made them. Links the person made since stay. The
--    moment is the handover's, or the one in the audit log where the handover
--    left with a guardian who erased their data.
-- 3. The links the app refuses from here on (`guardian-minted.ts`) are
--    revoked in the row as well, so that they show as revoked and an older
--    image refuses them too:
--    - made by somebody other than the account itself, unless the record is a
--      managed profile and they are still one of its guardians;
--    - on a managed profile, with a creator the audit log does not name.
--      Nobody can say it is not a former guardian's. The row is missing only
--      when the retention is set shorter than the link's age or when the
--      request failed before anybody got to see the link, and a guardian
--      makes a new one in a minute.
--    The link of a guardian who stays keeps working.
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
WHERE link."revoked_at" IS NULL
  AND link."expires_at" > (now() AT TIME ZONE 'UTC')
  AND (
    EXISTS (
        SELECT 1
        FROM "managed_profile_handovers" AS handover
        WHERE handover."profile_id" = link."user_id"
          AND handover."used_at" >= link."created_at"
    )
    OR EXISTS (
        SELECT 1
        FROM "audit_logs" AS entry
        WHERE entry."user_id" = link."user_id"
          AND entry."action" = 'managed_profile.claimed'
          AND entry."created_at" >= link."created_at"
    )
  );

UPDATE "clinician_share_links" AS link
SET "revoked_at" = (now() AT TIME ZONE 'UTC')
FROM "users" AS record
WHERE record."id" = link."user_id"
  AND link."revoked_at" IS NULL
  AND link."expires_at" > (now() AT TIME ZONE 'UTC')
  AND CASE
    WHEN link."created_by_id" IS NULL
        THEN record."managed_profile_at" IS NOT NULL
    WHEN link."created_by_id" = link."user_id"
        THEN FALSE
    ELSE record."managed_profile_at" IS NULL
        OR NOT EXISTS (
            SELECT 1
            FROM "account_grants" AS held
            JOIN "users" AS guardian ON guardian."id" = held."grantee_id"
            WHERE held."grantor_id" = link."user_id"
              AND held."grantee_id" = link."created_by_id"
              AND held."access" = 'MANAGE'
              AND held."accepted_at" IS NOT NULL
              AND held."revoked_at" IS NULL
              AND (held."expires_at" IS NULL OR held."expires_at" > now())
              AND guardian."deletion_requested_at" IS NULL
        )
  END;
