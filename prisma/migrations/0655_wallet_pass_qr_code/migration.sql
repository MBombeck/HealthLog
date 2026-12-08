-- Whether an Apple Wallet pass carries its QR code (v1.51).
--
-- The QR code links to the full card on this instance, which helps nobody
-- when the instance is not reachable from outside. The owner chooses when
-- making the pass; without the code, the front shows the allergies, the
-- medications and the emergency contact instead. The choice can be changed
-- later, and the pass in Wallet updates.
--
-- Not null with a default of true, so every pass made before keeps its code
-- and the previous image ignores the column after a rollback.
-- Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "wallet_passes"
        ADD COLUMN IF NOT EXISTS "qr_code" BOOLEAN NOT NULL DEFAULT true;
END
$migration$;
