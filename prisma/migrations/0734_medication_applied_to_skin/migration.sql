-- A medication applied to the skin: a cream, an ointment, a gel (#2278).
--
-- The row keeps `delivery_form = 'OTHER'`, which is what these medications
-- were entered as so far, and this flag says that OTHER means the skin. The
-- API serves the pair as `TOPICAL`. A new value of the enum
-- "medication_delivery_form" would stop the previous image from reading any
-- list that holds such a medication, since its client rejects a value it was
-- not built with; with the flag it reads OTHER and works as before.
--
-- Rerunnable: the column is guarded. A constant default rewrites nothing, so
-- the lock is held only for the catalogue change.
-- Reversibility: going back to the previous image needs no step; it ignores
-- the column. Dropping the column restores the previous schema, and these
-- medications stay OTHER.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "medications"
        ADD COLUMN IF NOT EXISTS "applied_to_skin" BOOLEAN NOT NULL DEFAULT false;
END
$migration$;
