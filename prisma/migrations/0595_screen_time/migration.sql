-- Screen time and phone usage from the Android sync (additive), part one:
-- three `measurement_type` members for the day figures (SCREEN_TIME,
-- SCREEN_TIME_EVENING, PHONE_UNLOCKS). The table for what a day's minutes
-- went to follows in 0596.
--
-- Postgres enum-add is non-transactional; the `IF NOT EXISTS` guard makes a
-- rerun safe. Forward-only: Postgres cannot remove an enum value, and with no
-- rows carrying them the members are inert.

ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'SCREEN_TIME';
ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'SCREEN_TIME_EVENING';
ALTER TYPE "measurement_type" ADD VALUE IF NOT EXISTS 'PHONE_UNLOCKS';
