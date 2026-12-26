import { Prisma } from "@/generated/prisma/client";

import { consumeImportedIntakesBatch } from "@/lib/medications/inventory/consumption";
import {
  personDeletionHolds,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";

/** One dose to write, its medication resolved. */
export interface ImportedIntake {
  medicationId: string;
  scheduledFor: string;
  /** `null` for a deliberate skip. */
  takenAt: string | null;
  idempotencyKey: string;
  doseTaken?: string;
}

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
 * chunk that committed is never worked again.
 *
 * An import a person starts brings back the doses it holds that were deleted
 * before it was submitted (`personDeletionHolds`). One deleted since stays
 * deleted, whenever the job runs or is started again: the person removed it
 * knowing the import. A deleted dose keeps its row and its key, and the unique on
 * `(user_id, idempotency_key)` covers deleted rows too, so the key is taken
 * off that row first; the row itself stays deleted, as every synced client
 * was told. Clearing a history does not return its doses to the stock, so a
 * dose that comes back takes over what the deleted row consumed instead of
 * consuming again.
 */
export async function writeImportedIntakes(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    origin: RecordWriteOrigin;
    submittedAt: Date;
    entries: readonly ImportedIntake[];
  },
) {
  const { userId, origin, submittedAt, entries } = input;
  const deleted = personDeletionHolds(origin)
    ? []
    : await tx.medicationIntakeEvent.findMany({
        where: {
          userId,
          medicationId: {
            in: [...new Set(entries.map((e) => e.medicationId))],
          },
          idempotencyKey: { in: entries.map((e) => e.idempotencyKey) },
          deletedAt: { lte: submittedAt },
        },
        select: { id: true, idempotencyKey: true, inventoryConsumption: true },
      });
  if (deleted.length > 0) {
    await tx.medicationIntakeEvent.updateMany({
      where: { id: { in: deleted.map((row) => row.id) } },
      data: { idempotencyKey: null },
    });
  }
  const consumedBefore = new Map(
    deleted
      .filter((row) => row.inventoryConsumption !== null)
      .map((row) => [row.idempotencyKey, row]),
  );

  const created = await tx.medicationIntakeEvent.createManyAndReturn({
    data: entries.map((entry) => {
      const takenAt = entry.takenAt === null ? null : new Date(entry.takenAt);
      const before = consumedBefore.get(entry.idempotencyKey);
      return {
        userId,
        medicationId: entry.medicationId,
        // The scheduled slot and the time taken are two separate facts, and
        // the export states both. Writing the take into both columns — which
        // is all the old two-field payload could express — asserts every
        // dose landed exactly on time, and no later edit recovers what that
        // overwrote.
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
        inventoryConsumption:
          takenAt !== null && before
            ? (before.inventoryConsumption as Prisma.InputJsonValue)
            : Prisma.DbNull,
      };
    }),
    skipDuplicates: true,
    select: {
      id: true,
      medicationId: true,
      takenAt: true,
      scheduledFor: true,
      idempotencyKey: true,
    },
  });

  // Inventory is per medication and a skip consumes nothing, so the created
  // rows are grouped and the skips left out. `consumeImportedIntakesBatch`
  // asserts it claimed every event handed to it, which only holds for rows
  // that carry a take and no consumption yet.
  const toConsume = new Map<
    string,
    Array<{ eventId: string; intakeAt: Date }>
  >();
  const takenOver: string[] = [];
  for (const event of created) {
    if (event.takenAt === null) continue;
    const before = consumedBefore.get(event.idempotencyKey);
    if (before) {
      takenOver.push(before.id);
      continue;
    }
    const entry = { eventId: event.id, intakeAt: event.takenAt };
    const bucket = toConsume.get(event.medicationId);
    if (bucket) bucket.push(entry);
    else toConsume.set(event.medicationId, [entry]);
  }
  if (takenOver.length > 0) {
    await tx.medicationIntakeEvent.updateMany({
      where: { id: { in: takenOver } },
      data: { inventoryConsumption: Prisma.DbNull },
    });
  }
  for (const [medicationId, events] of toConsume) {
    await consumeImportedIntakesBatch({
      client: tx,
      userId,
      medicationId,
      events,
    });
  }
  return created;
}
