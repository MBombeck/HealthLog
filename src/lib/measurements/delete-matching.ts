/**
 * "Delete all matching" for the measurement list (#1815): every reading the
 * list's filters select, deleted on the server by the filter itself, not by
 * a list of ids the client would have to page through first.
 *
 * - The filter is the list's own (`measurementFilterWhere`), so what is
 *   deleted is exactly what the list showed under it.
 * - A preview answers how many readings match, of which types, from which
 *   sources, and the first and last instant. The delete carries the count the
 *   person confirmed and is refused when the match has changed since, so a
 *   sync that landed in between is never deleted unseen.
 * - Deletes are tombstones (`deletedAt`), the same as every other delete in
 *   the list: a later sync of a deleted reading is refused as
 *   `deleted_in_healthlog` instead of written back.
 * - Computed scores are skipped, as the selection delete skips them: the
 *   server rewrites them from their inputs.
 * - A blood-pressure half takes the rest of its reading with it
 *   (`bloodPressureSiblings`), as the single and the selection delete do.
 * - Chunked: one bounded read and one bounded update per transaction, so
 *   tens of thousands of rows never sit in memory at once. Only the distinct
 *   `(type, day)` keys are kept for the rollup refold at the end.
 */
import { personDeletion } from "@/lib/sync/tombstone-repost";
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { bloodPressureSiblings } from "@/lib/measurements/blood-pressure-reading";
import {
  measurementFilterWhere,
  type MeasurementListFilter,
} from "@/lib/measurements/list/filter-where";
import { collapseToTypeDayKeys } from "@/lib/rollups/measurement-rollups";

/** Rows read and tombstoned per transaction. */
export const DELETE_MATCHING_CHUNK = 1000;

export interface DeleteMatchingPreview {
  count: number;
  /** Measured-at of the oldest and newest match, null when none match. */
  earliest: Date | null;
  latest: Date | null;
  types: MeasurementType[];
  sources: MeasurementSource[];
}

/** The filter's readings, computed scores left out. */
function matchingWhere(userId: string, filter: MeasurementListFilter) {
  return {
    ...measurementFilterWhere(userId, filter),
    NOT: { source: "COMPUTED" as const },
  } satisfies Prisma.MeasurementWhereInput;
}

/** What the confirmation shows. */
export async function previewDeleteMatching(
  userId: string,
  filter: MeasurementListFilter,
): Promise<DeleteMatchingPreview> {
  const where = matchingWhere(userId, filter);
  const [aggregate, types, sources] = await Promise.all([
    prisma.measurement.aggregate({
      where,
      _count: { _all: true },
      _min: { measuredAt: true },
      _max: { measuredAt: true },
    }),
    prisma.measurement.groupBy({
      by: ["type"],
      where,
      _count: { _all: true },
      orderBy: { type: "asc" },
    }),
    prisma.measurement.groupBy({
      by: ["source"],
      where,
      _count: { _all: true },
      orderBy: { source: "asc" },
    }),
  ]);
  return {
    count: aggregate._count._all,
    earliest: aggregate._min.measuredAt,
    latest: aggregate._max.measuredAt,
    types: types.map((t) => t.type),
    sources: sources.map((s) => s.source),
  };
}

export type DeleteMatchingOutcome =
  | { kind: "count_changed"; count: number }
  | {
      kind: "deleted";
      deleted: number;
      /** The distinct `(type, day)` keys the delete dirtied. */
      touched: Array<{ type: MeasurementType; measuredAt: Date }>;
    };

/**
 * Tombstone every reading the filter matches, after checking the match still
 * holds `expectedCount` readings.
 */
export async function deleteMatching(
  userId: string,
  filter: MeasurementListFilter,
  expectedCount: number,
): Promise<DeleteMatchingOutcome> {
  const where = matchingWhere(userId, filter);
  const count = await prisma.measurement.count({ where });
  if (count !== expectedCount) return { kind: "count_changed", count };

  // The person's deletion: no sync writes the readings back.
  const deletion = personDeletion();
  const touched = new Map<
    string,
    { type: MeasurementType; measuredAt: Date }
  >();
  let deleted = 0;
  // Each pass tombstones what it read, so the next read starts past it. The
  // bound only stops a pass that tombstoned nothing from looping forever.
  const maxPasses = Math.ceil(count / DELETE_MATCHING_CHUNK) + 2;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const { rows, tombstoned } = await underMeasurementLock(
      prisma,
      userId,
      async (tx) => {
        const batch = await tx.measurement.findMany({
          where,
          select: { id: true, type: true, source: true, measuredAt: true },
          orderBy: { id: "asc" },
          // dense-take: one chunk of the delete; each pass tombstones what it
          // read, and the loop reads the next chunk until none is left.
          take: DELETE_MATCHING_CHUNK,
        });
        if (batch.length === 0) return { rows: [], tombstoned: 0 };
        const siblings = await bloodPressureSiblings(tx, userId, batch, "live");
        const ids = [...batch, ...siblings].map((r) => r.id);
        const result = await tx.measurement.updateMany({
          where: { id: { in: ids }, userId, deletedAt: null },
          data: { ...deletion, syncVersion: { increment: 1 } },
        });
        return { rows: [...batch, ...siblings], tombstoned: result.count };
      },
    );
    if (rows.length === 0) break;
    deleted += tombstoned;
    for (const key of collapseToTypeDayKeys(
      rows.map((r) => ({ type: r.type, measuredAt: r.measuredAt })),
    )) {
      touched.set(`${key.type}|${key.measuredAt.toISOString()}`, key);
    }
    if (tombstoned === 0) break;
  }
  return { kind: "deleted", deleted, touched: [...touched.values()] };
}
