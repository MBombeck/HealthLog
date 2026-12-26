/**
 * One-shot repair: stored workouts whose activity is filed under another
 * sport since every source uses one bucket per activity, and iPhone workouts
 * whose sport another copy of the session names. The rules and what they
 * leave alone are in `src/lib/workouts/stored-sport.ts`, which every sync
 * applies to its own account as well; this is the pass over the accounts no
 * sync has touched.
 *
 * Bounded per run and idempotent: a changed row leaves the candidate set, the
 * next boot continues a larger backlog, and a boot with nothing left costs
 * two queries.
 */
import type { Job } from "pg-boss";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { jobDone, jobFailed, type JobOutcome } from "@/lib/jobs/job-outcome";
import { workerLog } from "@/lib/jobs/reminder/shared";
import { annotate } from "@/lib/logging/context";
import { withBackgroundEvent } from "@/lib/logging/background";
import {
  hasUnsettledSports,
  moveStoredSports,
  settleAppSports,
} from "@/lib/workouts/stored-sport";
import {
  WORKOUT_SPORT_REPAIR_QUEUE,
  WORKOUT_SPORT_REPAIR_SINGLETON_KEY,
} from "./workout-sport-repair-queue";

/** The queue handler: one bounded run over every account. */
export async function handleWorkoutSportRepair(
  _jobs: Job<Record<string, never>>[],
  prisma: PrismaClient = defaultPrisma,
): Promise<JobOutcome> {
  return withBackgroundEvent("job.workout_sport_repair", async () => {
    try {
      const moved = await moveStoredSports(prisma);
      const settled = await settleAppSports(prisma);
      const updated = moved.updated + settled.updated;
      const done = moved.done && settled.done;
      workerLog(
        "info",
        `[workout-sport-repair] moved=${moved.updated} settled=${settled.updated} done=${done}`,
      );
      annotate({
        action: { name: "workout.sport.repair" },
        meta: { moved: moved.updated, settled: settled.updated, done },
      });
      return jobDone({ candidates_scanned: updated, updated, unchanged: 0 });
    } catch (err) {
      workerLog("error", "[workout-sport-repair] failed", err);
      return jobFailed("workout sport repair failed", err);
    }
  });
}

/** Boot discovery: the one job, only while a row is left to change. */
export async function enqueueBootTimeWorkoutSportRepair(
  prisma: PrismaClient = defaultPrisma,
): Promise<{ enqueued: boolean; error: string | null }> {
  const boss = getGlobalBoss();
  if (!boss) return { enqueued: false, error: null };
  try {
    if (!(await hasUnsettledSports(prisma))) {
      return { enqueued: false, error: null };
    }
    const id = await boss.send(
      WORKOUT_SPORT_REPAIR_QUEUE,
      {},
      { singletonKey: WORKOUT_SPORT_REPAIR_SINGLETON_KEY, retryLimit: 2 },
    );
    return { enqueued: id !== null, error: null };
  } catch (err) {
    return {
      enqueued: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
