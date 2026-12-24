-- The batch expiry date of a vaccination record (1.51).
--
-- `vaccination_records.lot_expires_on`: the expiry date printed next to the
-- batch code on the vaccination card. Optional and date-only, NULL for every
-- existing row, so an upgrade changes nothing.
--
-- One nullable column without a default: no rewrite. IF NOT EXISTS keeps a
-- replay harmless. Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "vaccination_records"
        ADD COLUMN IF NOT EXISTS "lot_expires_on" DATE;
END
$migration$;
