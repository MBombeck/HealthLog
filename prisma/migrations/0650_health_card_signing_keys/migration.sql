-- SMART Health Card signing keys (#1437): the instance's ES256 keys. One
-- active row at a time, enforced by a partial unique index, so two requests
-- creating the first key at once cannot both win.
--
-- Purely additive: one table, nothing existing changes shape, nothing to
-- backfill. Every statement is guarded so a lock-timeout retry runs the file
-- again without a change.
-- Reversibility: dropping the table restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "health_card_signing_keys" (
        "id" TEXT NOT NULL,
        "kid" TEXT NOT NULL,
        "public_jwk" JSONB NOT NULL,
        "private_key_encrypted" BYTEA,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "retired_at" TIMESTAMP(3),
        CONSTRAINT "health_card_signing_keys_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "health_card_signing_keys_kid_key" ON "health_card_signing_keys"("kid");

    CREATE UNIQUE INDEX IF NOT EXISTS "health_card_signing_keys_one_active" ON "health_card_signing_keys"((true)) WHERE "retired_at" IS NULL;
END
$migration$;
