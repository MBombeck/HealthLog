/**
 * SparkyFitness hourly poll-cohort sync handler.
 *
 * Poll-only: SparkyFitness has no webhooks, so the single hourly cron tick
 * (no `userId`) walks every active account with a stored SparkyFitness
 * connection and syncs each via `syncUserSparkyFitness`. Accounts with the
 * `nutrients` module off or parked/reauth-required connections are skipped
 * cleanly inside `syncUserSparkyFitness`.
 */
import { ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import {
  recordSparkyFitnessSyncFailure,
  syncUserSparkyFitness,
} from "@/lib/sparkyfitness/sync";

import { makePollCohortHandler, type PollCohortPayload } from "./poll-cohort";

export type SparkyFitnessSyncPayload = PollCohortPayload;

export const handleSparkyFitnessSync = makePollCohortHandler({
  taskName: "job.sparkyfitness_sync",
  findCohort: async (prisma) => {
    const users = await prisma.user.findMany({
      where: {
        sparkyfitnessUrlEncrypted: { not: null },
        sparkyfitnessApiKeyEncrypted: { not: null },
        ...ACTIVE_ACCOUNT,
      },
      select: { id: true },
    });
    return users.map((u) => u.id);
  },
  syncUser: async (userId) =>
    (await syncUserSparkyFitness(userId, { skipWhenParked: true })).imported,
  recordFailure: recordSparkyFitnessSyncFailure,
});
