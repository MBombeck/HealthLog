-- What a dose row held before somebody replaced it.
--
-- A row keeps the idempotency key of the write whose outcome it holds. When
-- another outcome replaces that one (a take corrected to skipped), the key
-- left the row, and the same request sent again days later, from a phone that
-- had been offline or a file imported twice, found no trace of itself and
-- wrote the old outcome back. The key now stays on record here, so the repeat
-- is answered with the row as it stands.
--
-- `skipped` with `sync_version` says that a take replaced a skip and nothing
-- was written since: the undo of that take, tapped after `created_at`, may put
-- the skip back. Any other skip leaves a recorded take alone.
--
-- The nightly tombstone cleanup drops the rows after the sync horizon; the key
-- of an imported dose stays with the dose, since a file can come back any time.
--
-- A new, empty table; it goes with the dose row it describes.
-- Rerunnable: every statement is guarded, and the foreign keys stand in the
-- table definition. They take a short lock on the parents, bounded below.
-- Reversibility: drop the table.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "medication_intake_replaced_outcomes" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "intake_event_id" TEXT NOT NULL,
        "idempotency_key" TEXT,
        "skipped" BOOLEAN NOT NULL,
        "sync_version" INTEGER NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

        CONSTRAINT "medication_intake_replaced_outcomes_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "medication_intake_replaced_outcomes_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id")
            ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "medication_intake_replaced_outcomes_intake_event_id_fkey"
            FOREIGN KEY ("intake_event_id") REFERENCES "medication_intake_events"("id")
            ON DELETE CASCADE ON UPDATE CASCADE
    );

    CREATE INDEX IF NOT EXISTS "medication_intake_replaced_outcomes_user_id_idempotency_key_idx"
        ON "medication_intake_replaced_outcomes" ("user_id", "idempotency_key");
    CREATE INDEX IF NOT EXISTS "medication_intake_replaced_outcomes_intake_event_id_idx"
        ON "medication_intake_replaced_outcomes" ("intake_event_id");
END
$migration$;
