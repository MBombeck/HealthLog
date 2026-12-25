/**
 * The doses of a history file whose slot already has a row.
 *
 * The import inserts its rows in bulk and the live slot unique drops the ones
 * the ledger holds. Not every such row records a dose: the server keeps a
 * pending, missed or automatic row for a slot as well. Each dropped dose
 * therefore goes through the shared slot write, which decides by the one rule
 * for a dose (`scheduling/dose-rule.ts`): a file's take answers a slot nobody
 * took, and never touches a recorded take.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { MedicationImportEntry } from "@/lib/jobs/medication-intake-import";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";
import { lockMedicationInventory } from "@/lib/medications/inventory/consumption";
import { replacedKeys } from "@/lib/medications/scheduling/replaced-outcome";
import { lockSlots } from "@/lib/medications/scheduling/slot-lock";
import { applyCanonicalSlotWrite } from "@/lib/medications/scheduling/slot-upsert";

interface LandedDose {
  id: string;
  idempotencyKey: string | null;
  medicationId: string;
  /** The take that owes stock; null for a skip and for one already drawn. */
  takenAt: Date | null;
}

const slotOf = (row: { medicationId: string; scheduledFor: Date }) =>
  `${row.medicationId}|${row.scheduledFor.toISOString()}`;

/**
 * The locks of a chunk before its first write, in the order every writer takes
 * them (`slot-lock.ts`): all slots, then the stock of each medication. Taking
 * the stock of one dose and waiting for the slot of the next deadlocked with a
 * take of that slot. Answers the entries to write: without the doses imported
 * before and corrected since, which stay so.
 */
export async function claimChunk(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    entries: readonly MedicationImportEntry[];
    medicationIdOf: (entry: MedicationImportEntry) => string;
  },
): Promise<MedicationImportEntry[]> {
  const { userId, entries, medicationIdOf } = input;
  await lockSlots(
    tx,
    entries.map((entry) => ({
      userId,
      medicationId: medicationIdOf(entry),
      slot: new Date(entry.scheduledFor),
    })),
  );
  for (const id of [...new Set(entries.map(medicationIdOf))].sort()) {
    await lockMedicationInventory(tx, id);
  }
  const keys = entries.map((entry) => entry.idempotencyKey);
  const replaced = await replacedKeys(tx, userId, keys);
  return entries.filter((entry) => !replaced.has(entry.idempotencyKey));
}

/**
 * Write the entries the insert dropped onto their slots where the rule lets
 * them, and answer every dose of the chunk that is on the ledger now.
 */
export async function answerHeldSlots(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    entries: readonly MedicationImportEntry[];
    /** The rows the bulk insert wrote. */
    inserted: readonly LandedDose[];
    medicationIdOf: (entry: MedicationImportEntry) => string;
  },
): Promise<LandedDose[]> {
  const { userId, medicationIdOf } = input;
  const landed = [...input.inserted];
  const written = new Set(landed.map((dose) => dose.idempotencyKey));
  const doses = input.entries
    .filter((entry) => !written.has(entry.idempotencyKey))
    .map((entry) => ({
      ...entry,
      medicationId: medicationIdOf(entry),
      scheduledFor: new Date(entry.scheduledFor),
      takenAt: entry.takenAt === null ? null : new Date(entry.takenAt),
    }));
  if (doses.length === 0) return landed;
  const rows = await tx.medicationIntakeEvent.findMany({
    where: {
      userId,
      OR: [
        { idempotencyKey: { in: doses.map((d) => d.idempotencyKey) } },
        {
          deletedAt: null,
          medicationId: { in: [...new Set(doses.map((d) => d.medicationId))] },
          scheduledFor: { in: doses.map((d) => d.scheduledFor) },
        },
      ],
    },
  });
  // Imported before, live or since deleted by the person: stays as it is.
  const known = new Set(rows.map((row) => row.idempotencyKey));
  const live = rows.filter((row) => row.deletedAt === null);
  const taken = new Set(live.filter(holdsTake).map(slotOf));
  const answered = new Set(live.filter(holdsAnswer).map(slotOf));

  for (const dose of doses) {
    if (known.has(dose.idempotencyKey)) continue;
    const isTake = dose.takenAt !== null;
    // A take answers a slot without a take, a skip one without an answer.
    if ((isTake ? taken : answered).has(slotOf(dose))) continue;
    const applied = await applyCanonicalSlotWrite({
      client: tx,
      userId,
      medicationId: dose.medicationId,
      canonicalSlot: dose.scheduledFor,
      takenAt: dose.takenAt,
      skipped: !isTake,
      isExplicitTaken: isTake,
      isExplicitSkip: !isTake,
      idempotencyKey: dose.idempotencyKey,
      createSource: "IMPORT",
      doseTaken: dose.doseTaken ?? null,
      takenVia: "IMPORT",
      stockByCaller: true,
    });
    if (applied.noDowngradeNoOp) continue;
    landed.push({
      id: applied.row.id,
      idempotencyKey: dose.idempotencyKey,
      medicationId: dose.medicationId,
      // A row that kept a stock stamp has drawn already, and the batch claim
      // (`consumeImportedIntakesBatch`) refuses a stamped row.
      takenAt:
        applied.consumedTransition && applied.row.inventoryConsumption === null
          ? dose.takenAt
          : null,
    });
  }
  return landed;
}
