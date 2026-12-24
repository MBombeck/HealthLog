-- Marker units (#1785): a marker can take readings in further units, each
-- with a factor the person sets into the marker's own unit. A reading in one
-- of them is stored converted, the printed value kept beside it.
--
-- Purely additive: one table, nothing existing changes shape, nothing to
-- backfill. Every statement is guarded, the foreign keys and the check
-- included, so a lock-timeout retry runs the file again without a change.
-- Reversibility: dropping the table restores the previous schema; stored
-- readings are untouched either way.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "biomarker_units" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "biomarker_id" TEXT NOT NULL,
        "unit" VARCHAR(32) NOT NULL,
        "unit_normalised" VARCHAR(64) NOT NULL,
        "factor" DOUBLE PRECISION NOT NULL,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "biomarker_units_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "biomarker_units_biomarker_id_unit_normalised_key" ON "biomarker_units"("biomarker_id", "unit_normalised");
    CREATE INDEX IF NOT EXISTS "biomarker_units_user_id_idx" ON "biomarker_units"("user_id");

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'biomarker_units_factor_positive') THEN
        ALTER TABLE "biomarker_units"
            ADD CONSTRAINT "biomarker_units_factor_positive" CHECK ("factor" > 0 AND "factor" < 'Infinity'::float8);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'biomarker_units_user_id_fkey') THEN
        ALTER TABLE "biomarker_units"
            ADD CONSTRAINT "biomarker_units_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'biomarker_units_biomarker_id_fkey') THEN
        ALTER TABLE "biomarker_units"
            ADD CONSTRAINT "biomarker_units_biomarker_id_fkey" FOREIGN KEY ("biomarker_id") REFERENCES "biomarkers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
