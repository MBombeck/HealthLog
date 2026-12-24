/**
 * Why no status note about `metric` may be served or asked for, or `null`
 * when one may.
 *
 * The record's `statusText` capability first, then the person's selection
 * under "What the Coach sees" (`model-exclusions.ts`). A note about a measure
 * kept from models is never written, so its card answers the plain text as a
 * finished state, the way it does without a provider. Answered here, before
 * anything is queued: the generation stops at the same rule
 * (`status-provider.ts`) without leaving a note or a retry window, and a
 * client told to wait for it would wait for good.
 */
import { aiCapabilityToServe } from "@/lib/ai/capabilities/gate";
import type { AiUnavailableReason } from "@/lib/ai/capabilities/types";
import { readModelExclusions } from "@/lib/ai/coach/history-reach-read";
import { isExcludedFromModels } from "@/lib/ai/model-exclusions";

export async function statusNoteRefusal(
  userId: string,
  metric: string | undefined,
): Promise<AiUnavailableReason | null> {
  const capability = await aiCapabilityToServe(userId, "statusText");
  if (!capability.available) return capability.reason ?? "check_failed";
  if (metric === undefined) return null;
  return isExcludedFromModels(metric, await readModelExclusions(userId))
    ? "user_disabled"
    : null;
}
