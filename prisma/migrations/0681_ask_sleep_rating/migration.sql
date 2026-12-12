-- The start page's sleep-rating switch: the ask for a rating of last night
-- follows `sleep_rating` in the layout's `enabledHeroItemKinds`.
--
-- The list stores the ENABLED kinds, and only when it is not all of them. A
-- list saved before `sleep_rating` existed would read as "switched off",
-- although nobody switched it off. Append it to every stored, non-empty list
-- that lacks it. An empty list is every ask category turned off and stays
-- empty; a stored value that is not a list is left alone.
--
-- Idempotent: a list that already names it is skipped, so a start cut off
-- after a lock timeout runs again harmlessly.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    UPDATE "users"
    SET "dashboard_widgets_json" = jsonb_set(
          "dashboard_widgets_json",
          '{enabledHeroItemKinds}',
          ("dashboard_widgets_json" -> 'enabledHeroItemKinds') || '["sleep_rating"]'::jsonb
        )
    WHERE CASE
        WHEN jsonb_typeof("dashboard_widgets_json" -> 'enabledHeroItemKinds') = 'array'
        THEN jsonb_array_length("dashboard_widgets_json" -> 'enabledHeroItemKinds') > 0
          AND NOT ("dashboard_widgets_json" -> 'enabledHeroItemKinds') ? 'sleep_rating'
        ELSE FALSE
      END;
END
$migration$;
