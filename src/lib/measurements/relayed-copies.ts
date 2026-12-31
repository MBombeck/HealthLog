/**
 * A provider's reading replaces the copy its own app left in Apple Health.
 *
 * The Apple Health batch leaves a sample out when the direct integration
 * already delivered the reading (`batch-ingest/write-measurements.ts`). When
 * the phone was faster the copy is stored first, and the provider's row would
 * stand beside it. So every provider write looks for such a copy: an
 * `APPLE_HEALTH` row whose stored origin names that provider's app, at the
 * same time with the same shown value. One row stays, the direct one.
 *
 * The copy is tombstoned as one that may come back (`replacedCopyDeletion`),
 * never as the person's deletion. The phone sending it again is answered from
 * the direct reading: `duplicate` while that stands, `deleted_in_healthlog`
 * when the person deleted it. It does not have to send it again when the
 * direct reading goes for another reason, an ignored date range or a record
 * the provider took back: the copy is live again in the same transaction
 * (`reviveRelayedCopies`).
 *
 * What the person added to the copy, a note or a meal time, moves to the
 * direct row. Where that row already says something else, both rows stay.
 *
 * Tidying up is best effort: a failure is reported and never fails the sync,
 * the batch or the import it runs in. The next write finds what is left.
 */
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
} from "@/generated/prisma/client";
import { encryptNote, readNote } from "@/lib/crypto/note-cipher";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  INTEGRATION_BUNDLES,
  RELAYED_SPOT_TYPES,
  type BundledIntegration,
} from "@/lib/integrations/direct-integrations";
import { getEvent } from "@/lib/logging/context";
import { MEASURED_AT_TOLERANCE_MS } from "@/lib/measurements/cross-source-merge";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import {
  deletedByPerson,
  replacedCopyDeletion,
  REVIVED_ROW,
} from "@/lib/sync/tombstone-repost";
import {
  findSameReadings,
  readingKey,
  sameShownValue,
  type ComparableReading,
} from "./same-reading";

/** Copies read at a time; an import can span years of them. */
const COPY_PAGE = 1_000;

export const COPY_COLUMNS = {
  id: true,
  type: true,
  value: true,
  measuredAt: true,
  notes: true,
  notesEncrypted: true,
  glucoseContext: true,
} satisfies Prisma.MeasurementSelect;

export type Copy = Prisma.MeasurementGetPayload<{
  select: typeof COPY_COLUMNS;
}>;

/** A copy that went; its day has to be folded again. */
export type RetiredCopy = ComparableReading & { id: string };

/** Rows written by one of the maker's iOS apps, by their stored origin. */
const writtenBy = (integration: BundledIntegration) =>
  integration.bundleIds.map((id) => ({
    externalSourceVersion: { startsWith: `${id}|` },
  }));

/**
 * Retire the Apple Health copies of what `integration` holds between `from`
 * and `to`, and answer which went. A provider's own tail refolds the days: a
 * copy lies within two seconds of the reading that was written.
 */
export async function retireRelayedCopies(
  userId: string,
  integration: BundledIntegration,
  written: { types: Iterable<MeasurementType>; from: Date; to: Date },
): Promise<RetiredCopy[]> {
  const types = [...new Set(written.types)].filter((type) =>
    RELAYED_SPOT_TYPES.has(type),
  );
  const retired: RetiredCopy[] = [];
  if (types.length === 0) return retired;
  try {
    let from: Date | null = new Date(
      written.from.getTime() - MEASURED_AT_TOLERANCE_MS,
    );
    while (from) {
      const page: Copy[] = await prisma.measurement.findMany({
        where: {
          userId,
          source: "APPLE_HEALTH",
          type: { in: types },
          deletedAt: null,
          measuredAt: {
            gte: from,
            lte: new Date(written.to.getTime() + MEASURED_AT_TOLERANCE_MS),
          },
          // Named by its app, so a reading from anywhere else never matches.
          OR: writtenBy(integration),
        },
        select: COPY_COLUMNS,
        orderBy: { measuredAt: "asc" },
        // dense-take: a page, not a cap; the loop reads on from its last instant.
        take: COPY_PAGE,
      });
      // A full page may end between the two halves of a blood pressure, so
      // its last instant opens the next one.
      const next: Date | null =
        page.length === COPY_PAGE ? page[page.length - 1]!.measuredAt : null;
      const whole = next ? page.filter((c) => c.measuredAt < next) : page;
      retired.push(...(await retire(userId, integration.source, whole)));
      from = next;
    }
  } catch (err) {
    const message = `${integration.connection}: retiring relayed copies failed for ${userId}: ${err}`;
    const event = getEvent();
    if (event) event.addWarning(message);
    else console.warn(message);
  }
  return retired;
}

async function retire(
  userId: string,
  source: MeasurementSource,
  copies: readonly Copy[],
): Promise<RetiredCopy[]> {
  if (copies.length === 0) return [];
  const twins = await findSameReadings(prisma, userId, source, copies, {
    sameValue: sameShownValue,
  });
  return retirePairs(
    userId,
    [...twins].map(([i, twin]) => ({ copy: copies[i]!, directId: twin.id })),
  );
}

/**
 * Tombstone each copy whose direct reading stands, with what the person added
 * to it moved over, and answer which went. Also what retires a clinic's
 * reading beside the person's own (`clinic-readings.ts`).
 */
export async function retirePairs(
  userId: string,
  pairs: ReadonlyArray<{ copy: Copy; directId: string }>,
): Promise<RetiredCopy[]> {
  const { stays, moves } = await additionsToMove(pairs);
  const going = pairs.filter(({ copy }) => !stays.has(readingKey(copy)));
  if (going.length === 0) return [];
  return underMeasurementLock(prisma, userId, async (tx) => {
    // The pair was read before the lock. Where the direct reading has been
    // hidden or taken back since, its copy stays, or neither would be left.
    const live = new Set(
      (
        await tx.measurement.findMany({
          where: {
            id: { in: going.flatMap((p) => [p.copy.id, p.directId]) },
            deletedAt: null,
          },
          select: { id: true },
          // dense-take: the two rows of each pair, by id
          take: going.length * 2,
        })
      ).map((row) => row.id),
    );
    const gone = going.filter(
      (p) => live.has(p.copy.id) && live.has(p.directId),
    );
    if (gone.length === 0) return [];
    const directs = new Set(gone.map((p) => p.directId));
    for (const { directId, data } of moves) {
      if (!directs.has(directId)) continue;
      await tx.measurement.updateMany({
        where: { id: directId },
        data: { ...data, syncVersion: { increment: 1 } },
      });
    }
    await tx.measurement.updateMany({
      where: { id: { in: gone.map((p) => p.copy.id) } },
      data: { ...replacedCopyDeletion(), syncVersion: { increment: 1 } },
    });
    return gone.map((p) => p.copy);
  });
}

const hasNote = (row: Copy) =>
  row.notesEncrypted !== null || Boolean(row.notes);
const noteOf = (row: Copy) => readNote(row.notesEncrypted, row.notes);

interface Move {
  directId: string;
  data: Pick<
    Prisma.MeasurementUpdateManyMutationInput,
    "notesEncrypted" | "glucoseContext"
  >;
}

/**
 * Each copy's note and meal time its direct row lacks, and the readings whose
 * direct row holds another one, by `readingKey`: those copies stay.
 */
async function additionsToMove(
  pairs: ReadonlyArray<{ copy: Copy; directId: string }>,
): Promise<{ stays: Set<string>; moves: Move[] }> {
  const stays = new Set<string>();
  const annotated = pairs.filter(
    ({ copy }) => hasNote(copy) || copy.glucoseContext !== null,
  );
  if (annotated.length === 0) return { stays, moves: [] };
  const directs = new Map(
    (
      await prisma.measurement.findMany({
        where: { id: { in: annotated.map((p) => p.directId) } },
        select: COPY_COLUMNS,
      })
    ).map((row) => [row.id, row]),
  );
  const moves: Array<Move & { key: string }> = [];
  for (const { copy, directId } of annotated) {
    const direct = directs.get(directId);
    const key = readingKey(copy);
    if (
      !direct ||
      (hasNote(copy) && hasNote(direct) && noteOf(copy) !== noteOf(direct)) ||
      (copy.glucoseContext !== null &&
        direct.glucoseContext !== null &&
        copy.glucoseContext !== direct.glucoseContext)
    ) {
      stays.add(key);
      continue;
    }
    const data = {
      ...(hasNote(copy) && !hasNote(direct)
        ? { notesEncrypted: copy.notesEncrypted ?? encryptNote(copy.notes) }
        : {}),
      ...(copy.glucoseContext !== null && direct.glucoseContext === null
        ? { glucoseContext: copy.glucoseContext }
        : {}),
    };
    if (Object.keys(data).length > 0) moves.push({ key, directId, data });
  }
  // One half of a blood pressure that stays keeps the other with it.
  return { stays, moves: moves.filter((move) => !stays.has(move.key)) };
}

/**
 * The same over a span and every provider: the end of a file import, which
 * brings back a copy a provider's reading had replaced along with everything
 * else the person's own export holds.
 */
export async function retireRelayedCopiesOfAll(
  userId: string,
  span: { from: Date; to: Date },
): Promise<void> {
  for (const integration of INTEGRATION_BUNDLES) {
    await retireRelayedCopies(userId, integration, {
      types: RELAYED_SPOT_TYPES,
      ...span,
    });
  }
}

/** Direct readings per read, so one statement carries a bounded number of windows. */
const REVIVE_READINGS = 500;
/** One maker's app writes one sample a reading; a few more leave it room. */
const COPIES_PER_READING = 10;

/**
 * Bring back the copies `source`'s readings had replaced, now that those
 * readings are gone without the person having deleted them. Call it in the
 * transaction that takes them away, under the account's measurement lock.
 * One copy per reading, the nearest in time, and none beside another live row
 * of `source` that states the same. A copy the person keeps out of the Apple
 * Health sync stays away and loses its mark: no direct reading stands for it
 * any more. Answers what came back, for the days to fold again.
 */
export async function reviveRelayedCopies(
  tx: Prisma.TransactionClient,
  userId: string,
  source: MeasurementSource,
  gone: ReadonlyArray<{ type: MeasurementType; measuredAt: Date }>,
): Promise<RetiredCopy[]> {
  const integration = INTEGRATION_BUNDLES.find((i) => i.source === source);
  const readings = gone.filter(({ type }) => RELAYED_SPOT_TYPES.has(type));
  if (!integration || readings.length === 0) return [];
  const back = new Map<string, RetiredCopy>();
  for (let at = 0; at < readings.length; at += REVIVE_READINGS) {
    const part = readings.slice(at, at + REVIVE_READINGS);
    const copies = await tx.measurement.findMany({
      where: {
        userId,
        source: "APPLE_HEALTH",
        deletedAt: { not: null },
        replacedByDirectAt: { not: null },
        AND: [
          { OR: writtenBy(integration) },
          {
            OR: part.map(({ type, measuredAt }) => ({
              type,
              measuredAt: {
                gte: new Date(measuredAt.getTime() - MEASURED_AT_TOLERANCE_MS),
                lte: new Date(measuredAt.getTime() + MEASURED_AT_TOLERANCE_MS),
              },
            })),
          },
        ],
      },
      select: {
        id: true,
        type: true,
        value: true,
        measuredAt: true,
        deletedAt: true,
        deletedByPersonAt: true,
      },
      // dense-take: windows of four seconds, ten rows for each reading asked about
      take: part.length * COPIES_PER_READING,
    });
    const byType = Map.groupBy(
      copies.filter((copy) => !deletedByPerson(copy)),
      (copy) => copy.type,
    );
    for (const { type, measuredAt } of part) {
      const distance = (copy: RetiredCopy) =>
        Math.abs(copy.measuredAt.getTime() - measuredAt.getTime());
      const nearest = (byType.get(type) ?? [])
        .filter((copy) => distance(copy) <= MEASURED_AT_TOLERANCE_MS)
        .sort((a, b) => distance(a) - distance(b))[0];
      if (nearest) back.set(nearest.id, nearest);
    }
  }
  const candidates = [...back.values()];
  const stated = await findSameReadings(tx, userId, source, candidates, {
    sameValue: sameShownValue,
  });
  const free = candidates.filter((_, at) => !stated.has(at));
  const { kept, excluded } = await withoutExcludedReadings(
    tx,
    free,
    ({ type, measuredAt }) => ({
      userId,
      source: "APPLE_HEALTH",
      type,
      measuredAt,
    }),
  );
  if (excluded.size > 0) {
    await tx.measurement.updateMany({
      where: { id: { in: [...excluded].map((at) => free[at]!.id) } },
      data: { replacedByDirectAt: null },
    });
  }
  if (kept.length === 0) return [];
  await tx.measurement.updateMany({
    where: { id: { in: kept.map((copy) => copy.id) } },
    data: { ...REVIVED_ROW, syncVersion: { increment: 1 } },
  });
  return kept;
}

/**
 * Tombstone the stored rows of a record the provider took back, as a deletion
 * that is not the person's, and let the copies they had replaced stand again.
 */
export async function takeBackReadings(
  userId: string,
  source: MeasurementSource,
  rows: ReadonlyArray<{ id: string; type: MeasurementType; measuredAt: Date }>,
): Promise<{
  count: number;
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
}> {
  if (rows.length === 0) return { count: 0, touched: [] };
  return underMeasurementLock(prisma, userId, async (tx) => {
    // Only what this call took away: a row may have gone since it was read.
    const gone = await tx.measurement.updateManyAndReturn({
      where: { userId, id: { in: rows.map((r) => r.id) }, deletedAt: null },
      data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
      select: { type: true, measuredAt: true },
    });
    const back = await reviveRelayedCopies(tx, userId, source, gone);
    return { count: gone.length, touched: [...gone, ...back] };
  });
}
