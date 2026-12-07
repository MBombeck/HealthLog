/**
 * The queue facts of `document-folder-worker.ts`: the scheduled read of a
 * person's Google Drive folder or folder on this server (#1617).
 */
export const DOCUMENT_FOLDER_READ_QUEUE = "document-folder-read";

/**
 * Hourly at :41. Each pass reads only the folders that are due, so a folder
 * is read about every six hours, sooner while it has more to import, and
 * later after a failure.
 */
export const DOCUMENT_FOLDER_READ_CRON = "41 * * * *";
