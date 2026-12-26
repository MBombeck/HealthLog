/**
 * The `DataBackup.type` of the copy a restore takes first
 * (`PRE_RESTORE_<unix-ms>`, see `pre-restore-copy.ts`). A leaf module, so the
 * purge job and the admin backups list can name it without loading the copy
 * writer.
 */
export const PRE_RESTORE_BACKUP_TYPE_PREFIX = "PRE_RESTORE_";

/** Whether a `DataBackup.type` names a copy taken before a restore. */
export function isPreRestoreBackupType(type: string): boolean {
  return type.startsWith(PRE_RESTORE_BACKUP_TYPE_PREFIX);
}
