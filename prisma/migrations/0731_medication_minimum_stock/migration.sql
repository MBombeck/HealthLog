-- The minimum stock a person sets for one medication (#2248).
--
-- With fewer whole doses left than this, the medication shows a notice until
-- it is refilled, and the daily low-stock pass sends one notification. NULL =
-- none set: the medication warns as it did before.
--
-- Additive: a nullable column without a default rewrites nothing. It takes a
-- short lock on the table, bounded below.
-- Rerunnable: guarded by IF NOT EXISTS.
-- Reversibility: drop the column.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    ALTER TABLE "medications"
        ADD COLUMN IF NOT EXISTS "minimum_stock_doses" INTEGER;
END
$migration$;
