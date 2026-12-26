/**
 * Batch entries refused for a reason a released iPhone app does not know.
 *
 * The app moves on only when every entry of its page is settled, and it
 * settles a `skipped` entry by its reason. A reason from after its release
 * leaves the page open: it sends the same page again without end, and the
 * entries behind it wait. So such an app hears `duplicate`, which every build
 * settles, with the true reason beside it and no id, since nothing is stored.
 *
 * A build that names the reason in {@link FINAL_REASONS_HEADER} hears
 * `skipped`, as every other client does.
 *
 * Only for data the phone still holds. An app counts a `duplicate` as stored,
 * so a dose a person confirmed must never be answered this way.
 */
import { namedByClient } from "@/lib/dashboard/widgets/held-kinds";
import { annotate } from "@/lib/logging/context";
import { ownRecord } from "@/lib/own-key";

import { clientBuildOf } from "./deprecation";

/** The skip reasons a client settles, comma-separated, in any case. */
export const FINAL_REASONS_HEADER = "x-healthlog-final-reasons";

interface BatchAnswer<
  E extends { index: number; status: string; reason?: string },
> {
  duplicates: number;
  skipped: Array<{ index: number; reason: string }>;
  entries: E[];
}

/** Whether the caller is an iPhone app that does not settle `reason`. */
function holdsOn(request: Request, reason: string): boolean {
  const build = clientBuildOf(request.headers.get("user-agent"));
  if (!build?.startsWith("ios/")) return false;
  const named = request.headers.get(FINAL_REASONS_HEADER)?.toLowerCase();
  return !namedByClient(named ?? null).has(reason);
}

/**
 * The batch answer as this caller can settle it. `newReasons` are the skip
 * reasons of the route that came after released apps; `mayTell` leaves an
 * entry `skipped` whatever its reason. The caller logs the skips before; this
 * adds how many of them went out as `duplicate`.
 */
export function settledForOlderApps<
  E extends { index: number; status: string; reason?: string },
  B extends BatchAnswer<E>,
>(
  request: Request,
  answer: B & BatchAnswer<E>,
  newReasons: readonly string[],
  mayTell: (index: number) => boolean = () => true,
) {
  const held = new Set(newReasons.filter((reason) => holdsOn(request, reason)));
  const told = answer.skipped.filter(
    (skip) => held.has(skip.reason) && mayTell(skip.index),
  );
  if (told.length === 0) return answer;
  annotate({ meta: { told_duplicate_by_reason: skipsByReason(told) } });
  const indexes = new Set(told.map((skip) => skip.index));
  return {
    ...answer,
    duplicates: answer.duplicates + told.length,
    skipped: answer.skipped.filter((skip) => !indexes.has(skip.index)),
    entries: answer.entries.map((entry) =>
      indexes.has(entry.index)
        ? { ...entry, status: "duplicate" as const }
        : entry,
    ),
  };
}

/** How many entries each skip reason took, for the wide event. */
export function skipsByReason(
  skipped: ReadonlyArray<{ reason: string }>,
): Record<string, number> {
  const counts = ownRecord<number>();
  for (const { reason } of skipped) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}
