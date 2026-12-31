/**
 * Works out the stored daily results of one person again after their data
 * changed (`insights/daily-results/refresh.ts`). One person at a time, inside
 * the job's budget; a pass that runs out of it queues the rest.
 */
import type { Job } from "pg-boss";

import { refreshDailyResults } from "@/lib/insights/daily-results/refresh";
import {
  sendDailyResultsRefresh,
  type DailyResultsPayload,
} from "@/lib/jobs/daily-results-queue";
import { jobBudget } from "@/lib/jobs/job-budget";
import { jobDone, type JobOutcome } from "@/lib/jobs/job-outcome";
import { getWorkerPrisma } from "@/lib/jobs/reminder/shared";

export async function handleDailyResults(
  jobs: Job<DailyResultsPayload>[],
): Promise<JobOutcome> {
  const shouldStop = jobBudget(jobs);
  let stored = 0;
  let unchanged = 0;
  let removed = 0;
  let failed = 0;
  let continued = 0;
  for (const job of jobs) {
    const { userId, since } = job.data;
    const {
      outcomes,
      failed: days,
      stopped,
    } = await refreshDailyResults(getWorkerPrisma(), userId, {
      since: new Date(since),
      shouldStop,
    });
    stored += outcomes.stored;
    unchanged += outcomes.unchanged;
    removed += outcomes.removed;
    failed += days;
    if (stopped) {
      await sendDailyResultsRefresh({ userId, since }, 0);
      continued += 1;
    }
  }
  return jobDone({
    users: jobs.length,
    stored,
    unchanged,
    removed,
    failed,
    continued,
  });
}
