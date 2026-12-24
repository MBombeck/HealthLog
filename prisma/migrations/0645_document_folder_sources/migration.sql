-- Folders documents are read from on a schedule (#1617): a Google Drive folder
-- shared with a service account, or a folder on this server below the
-- operator's DOCUMENT_FOLDER_ROOT.
--
-- `document_folder_sources` holds at most one folder of each kind per account:
-- the folder, the sealed service account key (Drive only), and the read
-- schedule with its last outcome. A new, empty table: nothing is copied and
-- nothing runs until a person saves a folder. Reversibility: drop the table;
-- the scheduled read then finds nothing to do.
--
-- @retry-on-lock-timeout

DO $migration$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);

    CREATE TABLE IF NOT EXISTS "document_folder_sources" (
        "id" TEXT NOT NULL,
        "user_id" TEXT NOT NULL,
        "kind" VARCHAR(16) NOT NULL,
        "folder_ref" VARCHAR(1024) NOT NULL,
        "service_account_email" VARCHAR(320),
        "service_account_key_encrypted" TEXT,
        "enabled" BOOLEAN NOT NULL DEFAULT true,
        "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "last_attempt_at" TIMESTAMP(3),
        "last_outcome" VARCHAR(32),
        "last_imported_count" INTEGER NOT NULL DEFAULT 0,
        "last_export_checksum" VARCHAR(128),
        "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updated_at" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "document_folder_sources_pkey" PRIMARY KEY ("id")
    );

    CREATE UNIQUE INDEX IF NOT EXISTS "document_folder_sources_user_id_kind_key"
        ON "document_folder_sources" ("user_id", "kind");
    CREATE INDEX IF NOT EXISTS "document_folder_sources_enabled_next_attempt_at_idx"
        ON "document_folder_sources" ("enabled", "next_attempt_at");

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'document_folder_sources_user_id_fkey'
    ) THEN
        ALTER TABLE "document_folder_sources"
            ADD CONSTRAINT "document_folder_sources_user_id_fkey"
            FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END
$migration$;
