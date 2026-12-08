/**
 * The scheduled folder read (#1617): every pass reads the due Google Drive
 * folders and folders on this server (`src/lib/documents/folders/
 * read-folder.ts`) and stores what is new in the document vault. A "read now"
 * from the settings card marks the folder due and sends one job to the same
 * queue.
 *
 * The run reports counts of closed outcomes only. A folder's own outcome is
 * stamped on its row and shown on the person's card; a read that threw past
 * the stamp is counted as a failed item (`FanOutTally`).
 */
import type { Job } from "pg-boss";

import { readDueFolderSources } from "@/lib/documents/folders/read-folder";
import { jobDone, jobFailed, type JobOutcome } from "@/lib/jobs/job-outcome";
import { withBackgroundEvent } from "@/lib/logging/background";

export async function handleDocumentFolderRead(
  jobs: Job<Record<string, never>>[],
): Promise<JobOutcome> {
  return withBackgroundEvent("job.document_folder_read", async (event) => {
    try {
      const { counts, imported, tally } = await readDueFolderSources();
      for (const [outcome, count] of Object.entries(counts)) {
        event.addMeta(`outcome_${outcome}`, count);
      }
      return jobDone({
        jobs: jobs.length,
        imported,
        items_attempted: tally.attempted,
        items_failed: tally.failed,
        partial_failed: tally.partialFailed,
      });
    } catch (err) {
      return jobFailed("document folder read failed", err);
    }
  });
}
