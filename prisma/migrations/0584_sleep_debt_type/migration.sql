-- Sleep debt as a device reports it (additive).
--
-- One new `measurement_type` member. A WHOOP sleep record splits the night's
-- sleep need into components; the share that comes from sleep debt was summed
-- into SLEEP_NEED and lost. It is stored on its own now, so the sleep-debt
-- card can show the band's figure when the band leads the user's `sleepDebt`
-- source ladder. No backfill, no existing row touched.
--
-- Postgres enum-add is non-transactional; the `IF NOT EXISTS` guard makes a
-- rerun safe. Forward-only: Postgres cannot remove an enum value, and with no
-- rows carrying it the member is inert.

ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'SLEEP_DEBT';
