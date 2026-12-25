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
 * The copy is tombstoned as one that may come back (`appleHealthDeletion`),
 * never as the person's deletion. The phone sending it again is answered from
 * the direct reading: `duplicate` while that stands, `deleted_in_healthlog`
 * when the person deleted it. When the provider took the reading back, the
 * copy is the only one left and is written again.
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
import { appleHealthDeletion } from "@/lib/sync/tombstone-repost";
import {
  findSameReadings,
  readingKey,
  sameShownValue,
  type ComparableReading,
} from "./same-reading";

/** Copies read at a time; an import can span years of them. */
const COPY_PAGE = 1_000;

const COPY_COLUMNS = {
  id: true,
  type: true,
  value: true,
  measuredAt: true,
  notes: true,
  notesEncrypted: true,
  glucoseContext: true,
} satisfies Prisma.MeasurementSelect;

type Copy = Prisma.MeasurementGetPayload<{ select: typeof COPY_COLUMNS }>;

/** A copy that went; its day has to be folded again. */
export type RetiredCopy = ComparableReading & { id: string };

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
          OR: integration.bundleIds.map((id) => ({
            externalSourceVersion: { startsWith: `${id}|` },
          })),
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
  const pairs = [...twins].map(([i, twin]) => ({
    copy: copies[i]!,
    directId: twin.id,
  }));
  const { stays, moves } = await additionsToMove(pairs);
  const going = pairs
    .map(({ copy }) => copy)
    .filter((copy) => !stays.has(readingKey(copy)));
  if (going.length === 0) return [];
  await underMeasurementLock(prisma, userId, async (tx) => {
    for (const { directId, data } of moves) {
      await tx.measurement.updateMany({
        where: { id: directId },
        data: { ...data, syncVersion: { increment: 1 } },
      });
    }
    await tx.measurement.updateMany({
      where: { id: { in: going.map((c) => c.id) }, deletedAt: null },
      data: { ...appleHealthDeletion(), syncVersion: { increment: 1 } },
    });
  });
  return going;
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
