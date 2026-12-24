-- The side-effect log for every medication (v1.51).
--
-- Two entries that belong to no organ system: SKIN_REACTION and OTHER, whose
-- free text is the entry's encrypted note, and the category both are filed
-- under. Everything else a general medication offers is in the list already.
-- The values are appended; which medication offers which entry, and in what
-- order, lives in the taxonomy module, not in the enum.
--
-- A file of its own: a value added with `ALTER TYPE ... ADD VALUE` cannot be
-- used inside the transaction that adds it, and nothing here uses it.
-- Reversibility: a Postgres enum value cannot be dropped; an older image
-- never writes these.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TYPE "medication_side_effect_category" ADD VALUE IF NOT EXISTS 'GENERAL';
    ALTER TYPE "medication_side_effect_entry" ADD VALUE IF NOT EXISTS 'SKIN_REACTION';
    ALTER TYPE "medication_side_effect_entry" ADD VALUE IF NOT EXISTS 'OTHER';
END
$migration$;
