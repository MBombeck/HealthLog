import { invalidateUserData } from "@/lib/cache/invalidate";
import type { BackupRestoreJobView } from "@/lib/jobs/backup-restore-view";

/**
 * Evict the restored account's server caches in the process serving the
 * console.
 *
 * The job evicts them in the worker's process when the restore commits. In a
 * deployment that runs the worker apart from the web server
 * (`HEALTHLOG_PROCESS_TYPE=web` beside an `app-worker`), those are different
 * processes, and the web process would keep serving the account's pre-restore
 * dashboard until its caches aged out. The first time this process reports a
 * finished restore, it evicts them itself. Once per job per process; a second
 * eviction would only cost the next reader a cache miss.
 */
const evictedRestoreJobs = new Set<string>();

export function evictAfterRestore(job: BackupRestoreJobView): void {
  if (job.status !== "succeeded" && job.status !== "failed") return;
  if (evictedRestoreJobs.has(job.id)) return;
  evictedRestoreJobs.add(job.id);
  // A failed restore after its commit (`failed_after_commit`) changed the data
  // too; any other failure changed nothing, and evicting costs one cache miss.
  if (
    job.status === "succeeded" ||
    job.failure?.code === "failed_after_commit"
  ) {
    invalidateUserData(job.userId);
  }
}
