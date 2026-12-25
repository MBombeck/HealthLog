/**
 * "Delete all matching" for the measurement list (#1815): every reading the
 * list's filters select, deleted on the server by the filter itself, not by
 * a list of ids the client would have to page through first.
 *
 * - The filter is the list's own (`measurementFilterWhere`), so what is
 *   deleted is exactly what the list showed under it.
 * - A preview answers how many readings match, of which types, from which
 *   sources, and the first and last instant. The delete carries the count the
 *   person confirmed and is refused when the match has changed since, and it
 *   takes only rows no newer than the ones it counted, so a sync that lands
 *   in between or meanwhile is never deleted unseen.
 * - Deletes are tombstones (`deletedAt`), the same as every other delete in
 *   the list: a later sync of a deleted reading is refused as
 *   `deleted_in_healthlog` instead of written back.
 * - Computed scores are skipped, as the selection delete skips them: the
 *   server rewrites them from their inputs.
 * - A blood-pressure half takes the rest of its reading with it
 *   (`bloodPressureSiblings`), as the single and the selection delete do. A
 *   reading of which any part is newer than the count stays whole.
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
import {
  BP_READING_TYPES,
  bloodPressureSiblings,
} from "@/lib/measurements/blood-pressure-reading";
import { iterateSourcePages } from "@/lib/measurements/consolidation-base";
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

type TouchedDay = { type: MeasurementType; measuredAt: Date };
type MatchedRow = TouchedDay & { id: string; source: MeasurementSource };

export type DeleteMatchingOutcome =
  | { kind: "count_changed"; count: number }
  | {
      kind: "deleted";
      deleted: number;
      /** The distinct `(type, day)` keys the delete dirtied. */
      touched: TouchedDay[];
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
  const [matched, readings] = await prisma.$transaction(
    [
      prisma.measurement.aggregate({
        where,
        _count: { _all: true },
        _max: { updatedAt: true },
      }),
      // The halves a filter on one of them leaves out have writes of their own.
      prisma.measurement.aggregate({
        where: { userId, deletedAt: null, type: { in: BP_READING_TYPES } },
        _max: { updatedAt: true },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const count = matched._count._all;
  if (count !== expectedCount) return { kind: "count_changed", count };
  // Only what was counted. A sync that writes while the delete runs is newer
  // than the newest counted write and stays; taken from the rows, so no clock
  // that is off can hide one of them.
  const counted = matched._max.updatedAt;
  return {
    kind: "deleted",
    ...(await tombstoneMatching(
      userId,
      { ...where, ...(counted && { updatedAt: { lte: counted } }) },
      { siblingsUpTo: readings._max.updatedAt },
    )),
  };
}

/** What the parts of one blood-pressure reading share. */
const readingKey = (r: { source: MeasurementSource; measuredAt: Date }) =>
  `${r.source}|${r.measuredAt.getTime()}`;

/**
 * Tombstone every live reading under `where`, as the person's deletion (no
 * sync writes it back), and answer the distinct `(type, day)` keys it
 * dirtied. Walks along `measuredAt` with a cursor, so every filter has an
 * index to follow and the whole walk stays linear in what it deletes.
 */
export async function tombstoneMatching(
  userId: string,
  where: Prisma.MeasurementWhereInput,
  options: {
    /**
     * Take the rest of a blood-pressure reading along, unless a part of it
     * was written after this instant: then the reading stays as it is. Null
     * takes only the matched rows.
     */
    siblingsUpTo: Date | null;
  },
): Promise<{ deleted: number; touched: TouchedDay[] }> {
  const deletion = personDeletion();
  const touched = new Map<string, TouchedDay>();
  let deleted = 0;
  const { siblingsUpTo } = options;
  const select = { id: true, type: true, source: true, measuredAt: true };
  for await (const page of iterateSourcePages<MatchedRow>(
    prisma,
    where,
    select,
    DELETE_MATCHING_CHUNK,
  )) {
    deleted += await underMeasurementLock(prisma, userId, async (tx) => {
      // The page was read before the lock: a sync that rewrote one of its
      // rows while this waited is newer than the match and stays.
      const matches = { AND: [where, { id: { in: page.map((r) => r.id) } }] };
      let rows: MatchedRow[] = await tx.measurement.findMany({
        where: matches,
        select,
      });
      let siblings = siblingsUpTo
        ? await bloodPressureSiblings(tx, userId, rows, "live")
        : [];
      const rewritten = new Set(
        siblings.filter((r) => r.updatedAt > siblingsUpTo!).map(readingKey),
      );
      if (rewritten.size > 0) {
        rows = rows.filter((r) => !rewritten.has(readingKey(r)));
        siblings = siblings.filter((r) => !rewritten.has(readingKey(r)));
      }
      for (const key of collapseToTypeDayKeys(
        [...rows, ...siblings].map((r) => ({
          type: r.type,
          measuredAt: r.measuredAt,
        })),
      )) {
        touched.set(`${key.type}|${key.measuredAt.toISOString()}`, key);
      }
      const { count } = await tx.measurement.updateMany({
        where: {
          userId,
          deletedAt: null,
          OR: [
            { AND: [where, { id: { in: rows.map((r) => r.id) } }] },
            { id: { in: siblings.map((r) => r.id) } },
          ],
        },
        data: { ...deletion, syncVersion: { increment: 1 } },
      });
      return count;
    });
  }
  return { deleted, touched: [...touched.values()] };
}
