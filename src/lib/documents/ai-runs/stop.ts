/** The person stops a background read of their document (#1403). */
import { prisma } from "@/lib/db";

import { RUN_STOPPED, failAiRun, settleAiRunBudget } from "./store";
import { markQueuedSummaryUnavailable } from "./summary-run";
import type { AiRunParams } from "./types";

/**
 * Stop one of the record's runs. A queued one never starts and its
 * reservation goes back; a running one ends now, and what the call in flight
 * still returns is thrown away, because every read asks
 * `isRunLive` before it writes to the document. Null when there is no
 * such run, false when it had already ended.
 */
export async function stopAiRun(
  userId: string,
  id: string,
): Promise<{ stopped: boolean } | null> {
  const run = await prisma.documentAiRun.findFirst({
    where: { id, userId },
    select: { id: true, kind: true, documentId: true, paramsJson: true },
  });
  if (!run) return null;
  const params = run.paramsJson as unknown as AiRunParams | null;
  const queued = await failAiRun(id, RUN_STOPPED, "QUEUED");
  if (queued) await settleAiRunBudget(userId, params?.budget, 0, null);
  const stopped = queued || (await failAiRun(id, RUN_STOPPED, "RUNNING"));
  if (stopped && run.documentId && params?.summary?.persist) {
    await markQueuedSummaryUnavailable(userId, run.documentId);
  }
  return { stopped };
}
