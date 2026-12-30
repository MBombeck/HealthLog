/**
 * v1.43 — the `supplement-nutrient-recompute` queue: one account's whole
 * SUPPLEMENT history, recomputed after something that touches more than one
 * day changed (a composition saved, a medication deleted, its doses purged,
 * an import landed).
 *
 * The queue carries the `short` policy with a per-account `singletonKey`, the
 * shape the rollup recompute uses: sends that pile up while a pass is still
 * QUEUED collapse into it, which is safe because the handler reads the
 * account's live rows when it starts. A send issued while a pass is already
 * RUNNING queues a second one, so a change that lands mid-pass is never
 * stranded. The pass itself takes a per-account advisory lock.
 *
 * The queue MUST be registered in the rollup registrar
 * (`src/lib/jobs/reminder/register-rollup.ts`) so pg-boss provisions it.
 */
import { prisma } from "@/lib/db";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { annotate } from "@/lib/logging/context";
import { normalisePrefs } from "@/lib/modules/gate";
import { isOptInModule } from "@/lib/modules/registry";

export const SUPPLEMENT_NUTRIENT_RECOMPUTE_QUEUE =
  "supplement-nutrient-recompute";

/** Serial: a pass is a handful of queries per account. */
export const SUPPLEMENT_NUTRIENT_RECOMPUTE_CONCURRENCY = 1;

export interface SupplementNutrientRecomputePayload {
  userId: string;
  enqueuedAt: string;
}

/**
 * Loaded when a pass runs: the registry imports this module for the queue's
 * name, and the pass brings the whole schedule resolution with it.
 */
async function runRecompute(userId: string) {
  const { recomputeSupplementNutrientsForUser } = await import("./recompute");
  return recomputeSupplementNutrientsForUser(userId);
}

/**
 * Queue the account's full recompute. `queued: true` when the worker has it
 * (a fresh job, or one already waiting that will read this change). When no
 * queue is reachable the pass runs inline so the change is never lost, and
 * the answer is `queued: false`.
 */
export async function enqueueSupplementNutrientRecompute(
  userId: string,
): Promise<{ queued: boolean }> {
  const boss = getGlobalBoss();
  if (boss) {
    try {
      const payload: SupplementNutrientRecomputePayload = {
        userId,
        enqueuedAt: new Date().toISOString(),
      };
      await boss.send(SUPPLEMENT_NUTRIENT_RECOMPUTE_QUEUE, payload, {
        retryLimit: 3,
        retryDelay: 30,
        retryBackoff: true,
        singletonKey: `supplement-nutrient-recompute|${userId}`,
      });
      // A null id means a pass for this account is already queued and will
      // read this change when it starts.
      return { queued: true };
    } catch (err) {
      annotate({
        action: { name: "supplement_nutrients.enqueue_failed" },
        meta: { reason: err instanceof Error ? err.name : "unknown" },
      });
    }
  }
  await runRecompute(userId);
  return { queued: false };
}

/** The account's own `nutrients` switch in a stored preference blob. */
function nutrientsSwitchOn(prefs: unknown): boolean {
  const value = normalisePrefs(prefs).nutrients;
  return isOptInModule("nutrients") ? value === true : value !== false;
}

/**
 * Queue the full recompute when a preference write turned the account's
 * `nutrients` switch back on. While the module is off nothing is written
 * (`recompute.ts`), so a dose removed, a composition changed or a zone moved
 * in the meantime left the stored rows as they were; the first pass after
 * the switch puts them right instead of the next unrelated change.
 */
export async function recomputeSupplementsIfNutrientsTurnedOn(
  userId: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  if (nutrientsSwitchOn(before) || !nutrientsSwitchOn(after)) return;
  await enqueueSupplementNutrientRecompute(userId);
}

/** The pg-boss handler body for one job. */
export async function runSupplementNutrientRecompute(
  payload: SupplementNutrientRecomputePayload,
): Promise<{ rowsWritten: number; ran: boolean }> {
  return runRecompute(payload.userId);
}

/** Whether a medication has a stored composition (its doses add nutrients). */
export async function medicationHasComposition(
  userId: string,
  medicationId: string,
): Promise<boolean> {
  const row = await prisma.medicationIngredient.findFirst({
    where: { userId, medicationId },
    select: { id: true },
  });
  return Boolean(row);
}
