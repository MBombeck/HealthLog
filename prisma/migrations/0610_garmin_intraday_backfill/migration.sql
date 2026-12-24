-- Reopen the Garmin history import for the readings through the day.
--
-- The Garmin backfill gained three steps (heart rate through the day, SpO2
-- readings, overnight HRV readings). A connection whose import already
-- finished carries `garmin_backfill_completed_at`, which boot discovery reads
-- as "nothing left", so those steps would never run for it. Clearing the
-- stamp lets boot discovery send the import again: every step it already
-- finished is marked done in `garmin_backfill_progress` and is skipped, and
-- the new steps walk back from today. No measurement is touched.
--
-- Rerunnable: a rerun clears the stamp of an import that finished since,
-- which then walks nothing and stamps itself again.

UPDATE "users"
SET "garmin_backfill_completed_at" = NULL
WHERE "garmin_api_key_encrypted" IS NOT NULL
  AND "garmin_backfill_completed_at" IS NOT NULL;
