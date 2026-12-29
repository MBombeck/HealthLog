import { Prisma } from "@/generated/prisma/client";

import {
  answerHeldSlots,
  lockChunk,
  type ImportedIntake,
  type LandedDose,
} from "@/lib/medications/intake-import-converge";
import { consumeImportedIntakesBatch } from "@/lib/medications/inventory/consumption";
import { replacedKeys } from "@/lib/medications/scheduling/replaced-outcome";
import {
  personDeletionHolds,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";

/**
 * Where a submitted list comes from. A person imports one in the web app, on
 * a session; a token is a script or another program sending what it has, and
 * may send it again on its own.
 */
export function intakeImportOrigin(
  authMethod: "cookie" | "bearer",
): RecordWriteOrigin {
  return authMethod === "cookie" ? "file-import" : "sync";
}

/**
 * Write one chunk of an import and take its doses from the stock. Runs inside
 * the chunk's transaction, so a chunk that fails leaves nothing behind and a
 * chunk that committed is never worked again. Answers the doses that are on
 * the ledger because of it: a new row, or the row a slot nobody answered had.
 *
 * An import a person starts brings back the doses it holds that were deleted
 * before it was submitted ({@link freeDeletedDoses}). One deleted since stays
 * deleted, whenever the job runs or is started again: the person removed it
 * knowing the import. A dose corrected since it was imported stays corrected.
 */
export async function writeImportedIntakes(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    origin: RecordWriteOrigin;
    submittedAt: Date;
    entries: readonly ImportedIntake[];
  },
): Promise<LandedDose[]> {
  const { userId, origin, submittedAt } = input;
  const keys = input.entries.map((entry) => entry.idempotencyKey);
  await lockChunk(tx, userId, input.entries);
  const drawnBefore = personDeletionHolds(origin)
    ? new Map<string | null, DeletedDose>()
    : await freeDeletedDoses(tx, { userId, submittedAt, keys });
  const corrected = await replacedKeys(tx, userId, keys);
  const entries = input.entries.filter(
    (entry) => !corrected.has(entry.idempotencyKey),
  );

  const inserted = await tx.medicationIntakeEvent.createManyAndReturn({
    data: entries.map((entry) => {
      const takenAt = entry.takenAt === null ? null : new Date(entry.takenAt);
      return {
        userId,
        medicationId: entry.medicationId,
        // Two facts, and the export states both: the take in both columns
        // would say every dose landed exactly on time.
        scheduledFor: new Date(entry.scheduledFor),
        takenAt,
        // A null take on an imported row is a deliberate skip: the source
        // recorded that the person chose not to take that dose.
        skipped: takenAt === null,
        source: "IMPORT" as const,
        idempotencyKey: entry.idempotencyKey,
        ...(entry.doseTaken === undefined
          ? {}
          : { doseTaken: entry.doseTaken }),
      };
    }),
    skipDuplicates: true,
    select: {
      id: true,
      medicationId: true,
      takenAt: true,
      idempotencyKey: true,
    },
  });
  // A slot nobody answered has a row too; its dose is written onto it.
  const landed = await answerHeldSlots(tx, { userId, entries, inserted });

  // Inventory is per medication, so the landed rows are grouped, without the
  // ones that owe no stock: `consumeImportedIntakesBatch` asserts it claimed
  // every event handed to it, which only holds for a take without a stamp.
  const toConsume = new Map<
    string,
    Array<{ eventId: string; intakeAt: Date }>
  >();
  for (const dose of landed) {
    if (dose.takenAt === null) continue;
    const before = drawnBefore.get(dose.idempotencyKey);
    if (before) {
      await takeOverStock(tx, before, dose.id);
      continue;
    }
    const entry = { eventId: dose.id, intakeAt: dose.takenAt };
    const bucket = toConsume.get(dose.medicationId);
    if (bucket) bucket.push(entry);
    else toConsume.set(dose.medicationId, [entry]);
  }
  for (const [medicationId, events] of toConsume) {
    await consumeImportedIntakesBatch({
      client: tx,
      userId,
      medicationId,
      events,
    });
  }
  return landed;
}

interface DeletedDose {
  id: string;
  inventoryConsumption: Prisma.JsonValue;
}

/**
 * Let the doses of the list that were deleted before it was submitted be
 * written again. A deleted dose keeps its row and its key, and the unique on
 * `(user_id, idempotency_key)` covers deleted rows too, so the key is taken
 * off that row; the row itself stays deleted, as every synced client was
 * told. A dose corrected before it was deleted has its key among the replaced
 * outcomes instead. Answers, by key, the rows that had drawn from the stock.
 */
async function freeDeletedDoses(
  tx: Prisma.TransactionClient,
  input: { userId: string; submittedAt: Date; keys: string[] },
): Promise<Map<string | null, DeletedDose>> {
  const { userId, submittedAt, keys } = input;
  const deleted = { deletedAt: { lte: submittedAt } };
  const rows = await tx.medicationIntakeEvent.findMany({
    where: { userId, idempotencyKey: { in: keys }, ...deleted },
    select: { id: true, idempotencyKey: true, inventoryConsumption: true },
  });
  const outcomes = await tx.medicationIntakeReplacedOutcome.findMany({
    where: { userId, idempotencyKey: { in: keys }, intakeEvent: deleted },
    select: {
      id: true,
      idempotencyKey: true,
      intakeEvent: { select: { id: true, inventoryConsumption: true } },
    },
  });
  const free = { idempotencyKey: null };
  if (rows.length > 0) {
    await tx.medicationIntakeEvent.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: free,
    });
  }
  if (outcomes.length > 0) {
    await tx.medicationIntakeReplacedOutcome.updateMany({
      where: { id: { in: outcomes.map((outcome) => outcome.id) } },
      data: free,
    });
  }
  const drawn = new Map<string | null, DeletedDose>();
  const seen = new Set<string>();
  for (const [key, row] of [
    ...rows.map((row) => [row.idempotencyKey, row] as const),
    ...outcomes.map((o) => [o.idempotencyKey, o.intakeEvent] as const),
  ]) {
    // What a row drew goes to one dose, also when it once held two.
    if (row.inventoryConsumption === null || seen.has(row.id)) continue;
    seen.add(row.id);
    drawn.set(key, row);
  }
  return drawn;
}

/**
 * Clearing a history does not return its doses to the stock, so a dose that
 * comes back takes over what the deleted row drew instead of drawing again.
 */
async function takeOverStock(
  tx: Prisma.TransactionClient,
  deleted: DeletedDose,
  eventId: string,
): Promise<void> {
  await tx.medicationIntakeEvent.update({
    where: { id: deleted.id },
    data: { inventoryConsumption: Prisma.DbNull },
  });
  await tx.medicationIntakeEvent.update({
    where: { id: eventId },
    data: {
      inventoryConsumption:
        deleted.inventoryConsumption as Prisma.InputJsonValue,
    },
  });
}
