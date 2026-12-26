/**
 * The person's Coach lookback limit, read from their saved preferences. Kept
 * apart from `history-reach.ts` so that module stays free of database access
 * and can be imported by client code (the settings picker).
 */
import { prisma } from "@/lib/db";
import {
  modelExclusionsFor,
  type ModelExclusions,
} from "@/lib/ai/model-exclusions";
import { resolveModuleMap } from "@/lib/modules/gate";
import {
  parseCoachPrefs,
  type CoachExcludeMetric,
} from "@/lib/validations/coach-prefs";
import { reachFromPrefs, type CoachHistoryReach } from "./history-reach";
import { coachExclusions } from "./scope-gate";

export async function readCoachReach(
  userId: string,
): Promise<CoachHistoryReach> {
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: { coachPrefsJson: true },
  });
  return reachFromPrefs(parseCoachPrefs(row?.coachPrefsJson));
}

/**
 * The person's Coach exclusions, as every Coach read applies them: their own
 * `excludeMetrics` plus the sources of each switched-off module. For a read
 * that does not go through the snapshot builder (`get_day`).
 */
export async function readCoachExclusions(
  userId: string,
): Promise<ReadonlySet<CoachExcludeMetric>> {
  const [row, moduleMap] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { coachPrefsJson: true },
    }),
    resolveModuleMap(userId),
  ]);
  return coachExclusions(parseCoachPrefs(row?.coachPrefsJson), moduleMap);
}

/**
 * The same exclusions as the kinds every model-bound exit removes
 * (`model-exclusions.ts`): for the surfaces outside the Coach that hand the
 * record to a model (the period narrative, the score and status texts).
 */
export async function readModelExclusions(
  userId: string,
): Promise<ModelExclusions> {
  return modelExclusionsFor(await readCoachExclusions(userId));
}
