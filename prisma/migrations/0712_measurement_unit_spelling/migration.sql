-- Two spellings of a stored unit no reader knows.
--
-- Polar's distance was written as "meters" while every other source, the
-- display transform and the CSV import say "m"; the list showed the raw word
-- without a conversion and the app's own CSV export could not be read back.
-- A walking-steadiness or loud-environment reading entered by hand was stored
-- as "unknown", because the unit table had no line for either type.
--
-- "sync_version" and "updated_at" move with the unit, so a phone that mirrors
-- the row reads it again. Nothing else changes: the values were right.
--
-- Rerunnable: a second run finds no row in either spelling. One pass over the
-- table, which has no index by unit; it changes one row per Polar day.
--
-- @retry-on-lock-timeout

SET LOCAL statement_timeout = '10min';

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    UPDATE "measurements"
    SET "unit" = CASE "type"
          WHEN 'WALKING_RUNNING_DISTANCE' THEN 'm'
          WHEN 'WALKING_STEADINESS' THEN '%'
          ELSE 'count'
        END,
        "sync_version" = "sync_version" + 1,
        "updated_at" = NOW()
    WHERE ("type" = 'WALKING_RUNNING_DISTANCE' AND "unit" = 'meters')
       OR ("type" IN ('WALKING_STEADINESS', 'AUDIO_EXPOSURE_EVENT')
           AND "unit" = 'unknown');
END
$migration$;
