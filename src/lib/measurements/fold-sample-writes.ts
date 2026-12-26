/**
 * What a fold does to the raw samples of a day it folded, keyed on their ids:
 * read them back, delete them, or tombstone them.
 *
 * A day's samples are not bounded. A heart-rate day from a watch or a
 * backfill can hold 40,000, and a single statement over that many ids is
 * refused by Postgres's bind-parameter limit (#2224), so the ids go one chunk
 * per statement (`db-id-lists.ts`). Every pass of the consolidation family
 * writes its samples through here, and `id-list-parameter-limit-guard.test.ts`
 * fails on a filter over sample ids in it that is not a chunk.
 */
import type { Prisma } from "@/generated/prisma/client";
import { countOverIdChunks, findOverIdChunks } from "@/lib/db-id-lists";

type SampleClient = Pick<Prisma.TransactionClient, "measurement">;

/** The columns a fold reads back from its samples. */
const SAMPLE_SELECT = {
  id: true,
  type: true,
  value: true,
  measuredAt: true,
  externalId: true,
} as const;

/** The rows of `ids` that still exist, tombstoned or not. */
export function readSamples(tx: SampleClient, ids: readonly string[]) {
  return findOverIdChunks(ids, (chunk) =>
    tx.measurement.findMany({
      where: { id: { in: chunk } },
      select: SAMPLE_SELECT,
    }),
  );
}

/**
 * Delete the rows of `ids`, the live ones only unless `liveOnly` is false.
 * Returns how many went.
 */
export function deleteSamples(
  tx: SampleClient,
  ids: readonly string[],
  { liveOnly = true }: { liveOnly?: boolean } = {},
): Promise<number> {
  return countOverIdChunks(ids, (chunk) =>
    tx.measurement.deleteMany({
      where: { id: { in: chunk }, ...(liveOnly ? { deletedAt: null } : {}) },
    }),
  );
}

/** Tombstone the live rows of `ids` at `at`. Returns how many. */
export function tombstoneSamples(
  tx: SampleClient,
  ids: readonly string[],
  at: Date = new Date(),
): Promise<number> {
  return countOverIdChunks(ids, (chunk) =>
    tx.measurement.updateMany({
      where: { id: { in: chunk }, deletedAt: null },
      data: { deletedAt: at },
    }),
  );
}
