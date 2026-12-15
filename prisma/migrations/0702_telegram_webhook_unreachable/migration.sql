-- A Telegram channel can be on while Telegram cannot reach this server: the
-- bot sends, but button presses and replies have nowhere to go. The column
-- holds when the webhook registration last failed; NULL means the webhook is
-- registered (every channel switched on so far registered one, so none
-- starts unreachable). `webhook_unreachable_reason` holds why, as the code
-- of its sentence: the address or secret this server checked, or the reason
-- Telegram gave when it refused the webhook.
--
-- Rerunnable: the columns are guarded. A nullable column without a default
-- rewrites nothing, so the lock is held only for the catalogue change.
-- Reversibility: dropping the columns restores the previous schema.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "notification_channels"
        ADD COLUMN IF NOT EXISTS "webhook_unreachable_at" TIMESTAMP(3),
        ADD COLUMN IF NOT EXISTS "webhook_unreachable_reason" TEXT;
END
$migration$;
