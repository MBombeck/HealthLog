-- The dashboard layout drops the pinned tile (1.51): the tiles follow the
-- saved order alone, so "always in the row" has nothing left to do.
--
-- The pin is removed and the tile keeps exactly the state it showed until
-- now: `tileVisible` as stored, or `visible` for an entry without it. A
-- pinned tile that was switched off stays off, since the pin never showed a
-- switched-off tile. The chart switch (`visible`) is left as it is. An
-- account with a pin had chosen its tiles and keeps that choice as
-- `tilesCustomized`, since the pin that showed it is gone.
--
-- Only layouts that hold a pin are touched (the serializer stored only
-- `true`); a stored value whose `widgets` is not a list is left alone.
--
-- Idempotent: a rerun finds no pin left and changes nothing. Reversibility:
-- nothing to undo; a pin has no effect after 1.51.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    UPDATE "users" AS u
    SET "dashboard_widgets_json" = jsonb_set(
          u."dashboard_widgets_json" || '{"tilesCustomized": true}'::jsonb,
          '{widgets}',
          (
            SELECT jsonb_agg(
              CASE
                WHEN jsonb_typeof(w) <> 'object' OR NOT (w ? 'pinned') THEN w
                WHEN jsonb_typeof(w -> 'tileVisible') = 'boolean'
                  THEN w - 'pinned'
                ELSE (w - 'pinned') || jsonb_build_object(
                  'tileVisible',
                  COALESCE(w -> 'visible', 'false'::jsonb)
                )
              END
              ORDER BY ord
            )
            FROM jsonb_array_elements(u."dashboard_widgets_json" -> 'widgets')
              WITH ORDINALITY AS e(w, ord)
          )
        )
    WHERE jsonb_typeof(u."dashboard_widgets_json") = 'object'
      AND jsonb_typeof(u."dashboard_widgets_json" -> 'widgets') = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(u."dashboard_widgets_json" -> 'widgets') AS w
        WHERE jsonb_typeof(w) = 'object' AND w -> 'pinned' = 'true'::jsonb
      );
END
$migration$;
