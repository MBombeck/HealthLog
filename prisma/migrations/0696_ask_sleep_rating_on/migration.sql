-- The start page's sleep-rating question is on for every account, the ones
-- with a saved layout included; it stays a switch under Settings, Dashboard.
--
-- `enabledHeroItemKinds` stores the ENABLED kinds, and only when it is not
-- all of them. A list saved before `sleep_rating` existed would read as
-- "switched off", although nobody switched it off. Append it to every
-- stored, non-empty list that lacks it, the way 0580 did for
-- `feature_offer`.
--
-- What stays as it is:
--   * an empty list: every ask category turned off, which is the one stored
--     state that excludes the question explicitly;
--   * a list that already names `sleep_rating`;
--   * no stored list (every kind is on already) and a stored value that is
--     not an object holding a list.
-- A list without `sleep_rating` cannot have excluded it on purpose before
-- this release, since no released build offered the switch. After it, the
-- migration has run and never runs again, so a later "off" is kept.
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
        WHEN jsonb_typeof("dashboard_widgets_json") = 'object'
          AND jsonb_typeof("dashboard_widgets_json" -> 'enabledHeroItemKinds') = 'array'
        THEN jsonb_array_length("dashboard_widgets_json" -> 'enabledHeroItemKinds') > 0
          AND NOT ("dashboard_widgets_json" -> 'enabledHeroItemKinds') ? 'sleep_rating'
        ELSE FALSE
      END;
END
$migration$;
