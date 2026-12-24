/**
 * The dismiss ledger for the digest (Today rail dismiss). Only the
 * observational kinds (milestone, ECG, tension window, same-time baseline)
 * can ever be dismissed, so only their candidate keys are worth looking up,
 * never a full per-user history read: at most a handful of keys, one indexed
 * `IN (...)`, and no read at all when there is no candidate.
 */
import { prisma } from "@/lib/db";

export async function readDismissedItemKeys(
  userId: string,
  candidateItemKeys: readonly string[],
): Promise<Set<string>> {
  if (candidateItemKeys.length === 0) return new Set();
  const rows = await prisma.dismissedPriorityItem.findMany({
    where: { userId, itemKey: { in: [...candidateItemKeys] } },
    select: { itemKey: true },
  });
  return new Set(rows.map((r) => r.itemKey));
}
