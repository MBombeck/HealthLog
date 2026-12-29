/**
 * Batch entries refused for a reason a released iPhone app does not know.
 *
 * The app moves on only when every entry of its page is settled, and it
 * settles a `skipped` entry by its reason. A reason from after its release
 * leaves the page open. Workouts and doses are sent again without end, and
 * those behind the page wait; readings are sent again a few times, then the whole page is
 * listed as refused. So such an app hears `duplicate`, which every build
 * settles, with the true reason beside it and no id, since nothing is stored.
 *
 * A build that names the reason in {@link FINAL_REASONS_HEADER} hears
 * `skipped`, as every other client does.
 *
 * Only for data the phone still holds. An app counts a `duplicate` as stored,
 * so a dose a person confirmed or a reading of a paired cuff must never be
 * answered this way.
 */
import { namedByClient } from "@/lib/dashboard/widgets/held-kinds";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";

import { clientBuildOf } from "./deprecation";

/** The skip reasons a client settles, comma-separated, in any case. */
export const FINAL_REASONS_HEADER = "x-healthlog-final-reasons";

interface Skip {
  index: number;
  reason: string;
}

/** Who sent a batch, and which of its skips it hears as `duplicate`. */
export interface BatchCaller {
  build: string | null;
  hearsDuplicate: (skip: Skip) => boolean;
}

/**
 * `newReasons` are the skip reasons of the route that came after released
 * apps; `mayTell` leaves an entry `skipped` whatever its reason.
 */
export function batchCaller(
  request: Request,
  newReasons: readonly string[],
  mayTell: (index: number) => boolean = () => true,
): BatchCaller {
  const build = clientBuildOf(request.headers.get("user-agent"));
  const named = namedByClient(
    request.headers.get(FINAL_REASONS_HEADER)?.toLowerCase() ?? null,
  );
  const held = build?.startsWith("ios/")
    ? newReasons.filter((reason) => !named.has(reason))
    : [];
  return {
    build,
    hearsDuplicate: ({ index, reason }) =>
      held.includes(reason) && mayTell(index),
  };
}

/** The batch answer as `caller` can settle it. */
export function answerFor<
  E extends { index: number; status: string; reason?: string },
  A extends { duplicates: number; skipped: Skip[]; entries: E[] },
>(caller: BatchCaller, answer: A & { entries: E[] }) {
  const told = new Set(
    answer.skipped.filter(caller.hearsDuplicate).map((skip) => skip.index),
  );
  return {
    ...answer,
    duplicates: answer.duplicates + told.size,
    skipped: answer.skipped.filter((skip) => !told.has(skip.index)),
    entries: answer.entries.map((entry) =>
      told.has(entry.index)
        ? { ...entry, status: "duplicate" as const }
        : entry,
    ),
  };
}

/**
 * What the audit row and the wide event of a batch say about its refused
 * entries: how many the database refused, which build sent them, and how many
 * it heard as `duplicate`. Nothing for a batch without any.
 */
export function refusalFigures(
  caller: BatchCaller | undefined,
  skipped: readonly Skip[],
) {
  const unwritable = skipped.filter(
    (skip) => skip.reason === UNWRITABLE_REASON,
  ).length;
  const told = caller ? skipped.filter(caller.hearsDuplicate).length : 0;
  if (unwritable + told === 0) return {};
  return {
    unwritable,
    client_build: caller?.build ?? null,
    told_duplicate: told,
  };
}
