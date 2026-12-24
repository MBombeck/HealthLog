-- One rule per source, metric and range (#1814). Saving a rule looked for an
-- equal one and then created it, so two quick saves could both create one.
-- Equal rules keep the oldest; the others are removed first, which changes
-- nothing for any sync, since equal rules keep out the same readings. The
-- unique index then makes a second save fail instead, and the app answers it
-- with the rule that exists.
--
-- NULLS NOT DISTINCT (PG15+; the bundled database is 18): a metric switched
-- off has no bounds, and two such rules are equal. Prisma would generate the
-- index NULLS DISTINCT; the schema notes it.
--
-- Rerunnable: the delete finds nothing the second time and the index is
-- guarded. The table is locked against writes from the delete to the build,
-- so no equal rule slips in between. The table holds a handful of rows per account.
-- Reversibility: dropping the unique index and recreating
-- "sync_exclusions_user_id_source_idx" restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    LOCK TABLE "sync_exclusions" IN SHARE ROW EXCLUSIVE MODE;

    DELETE FROM "sync_exclusions" AS d
     USING "sync_exclusions" AS k
     WHERE d."user_id" = k."user_id"
       AND d."source" = k."source"
       AND d."type" = k."type"
       AND d."from_at" IS NOT DISTINCT FROM k."from_at"
       AND d."to_at" IS NOT DISTINCT FROM k."to_at"
       AND (k."created_at", k."id") < (d."created_at", d."id");

    CREATE UNIQUE INDEX IF NOT EXISTS "sync_exclusions_user_id_source_type_from_at_to_at_key"
        ON "sync_exclusions" ("user_id", "source", "type", "from_at", "to_at")
        NULLS NOT DISTINCT;

    -- The unique index leads with (user_id, source) and serves every lookup
    -- the old index did.
    DROP INDEX IF EXISTS "sync_exclusions_user_id_source_idx";
END
$migration$;
