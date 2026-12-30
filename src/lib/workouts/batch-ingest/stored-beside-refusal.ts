/**
 * Whether a refused entry's workout is stored, for the entry's answer.
 *
 * `unwritable` alone does not say what is missing: the whole workout, or only
 * the curve, track or edit sent for one that was there before. The plan knew
 * at the start of the write, but another entry of the batch, or another
 * request, may have stored a workout under the same id since. So it is read
 * after the write, by the key the database holds unique.
 */
import type { MeasurementSource } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";

import type { EntryResult, PreparedWorkout } from "./entries";

const keyOf = (key: { source: string; externalId: string | null }) =>
  `${key.source}::${key.externalId}`;

export async function sayWhetherStored(
  userId: string,
  entries: readonly PreparedWorkout[],
  results: readonly EntryResult[],
): Promise<void> {
  const refused = entries.flatMap(({ index, dedupKey }) => {
    const result = results[index];
    return result?.status === "skipped" && result.reason === UNWRITABLE_REASON
      ? [{ result, dedupKey }]
      : [];
  });
  if (refused.length === 0) return;
  const keys = refused.flatMap(({ dedupKey }) => (dedupKey ? [dedupKey] : []));
  const rows =
    keys.length === 0
      ? []
      : await prisma.workout.findMany({
          where: {
            userId,
            source: {
              in: [
                ...new Set(keys.map((k) => k.source)),
              ] as MeasurementSource[],
            },
            externalId: { in: keys.map((k) => k.externalId) },
          },
          select: { source: true, externalId: true },
        });
  const stored = new Set(rows.map(keyOf));
  for (const { result, dedupKey } of refused) {
    // Without an id nothing stored can be this entry's workout.
    result.workoutStored = dedupKey !== null && stored.has(keyOf(dedupKey));
  }
}
