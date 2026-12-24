/**
 * Writes on one intake row by id, serialised with every other writer of its
 * slot (`slot-lock.ts`).
 *
 * The status and edit routes address a row by id rather than by slot. They
 * used to update it without the slot lock, so a take could land on a row an
 * undo had just tombstoned and report success while the dose was gone. And a
 * slot move refunded and tombstoned the source row before the target write,
 * outside any transaction: a target slot that already held a take answered a
 * no-op the move ignored, so the moved dose vanished with a 200 and its
 * stock refunded, and a failure between the two steps lost the dose too.
 *
 * Both now run inside one transaction holding the slot locks, write only a
 * live row (`deletedAt: null`), and a move onto a taken slot rolls back whole.
 */
import type {
  IntakeTakenVia,
  MedicationIntakeEvent,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { isP2002 } from "@/lib/prisma-errors";
import {
  lockSlot,
  slotLockKey,
  withSlotLock,
} from "@/lib/medications/scheduling/slot-lock";
import type { ApplyCanonicalSlotWriteResult } from "@/lib/medications/scheduling/slot-upsert";

type Tx = Prisma.TransactionClient;

interface SlotRef {
  userId: string;
  medicationId: string;
}

/** Why a by-id write did not happen. */
export type RowWriteRefusal = "gone" | "occupied" | "changedSinceSeen";

/** The 409 of a write or undo that names an older version of the row. */
export const CHANGED_SINCE_SEEN = {
  message: "The dose changed since it was read",
  status: 409,
  errorCode: "medications.intake.changedSinceSeen",
} as const;

class Refused extends Error {
  constructor(readonly reason: RowWriteRefusal) {
    super(reason);
  }
}

/** The live row under the lock, still at the version the caller saw, if any. */
async function readLiveRow(
  tx: Tx,
  ref: SlotRef & { id: string; seenVersion?: number },
): Promise<MedicationIntakeEvent> {
  const row = await tx.medicationIntakeEvent.findFirst({
    where: { id: ref.id, userId: ref.userId, deletedAt: null },
  });
  if (!row) throw new Refused("gone");
  if (ref.seenVersion !== undefined && row.syncVersion !== ref.seenVersion) {
    throw new Refused("changedSinceSeen");
  }
  return row;
}

async function inLockedTx<T>(
  ref: SlotRef,
  slots: Date[],
  run: (tx: Tx) => Promise<T>,
): Promise<T | RowWriteRefusal> {
  // A fixed order, so two moves in opposite directions cannot deadlock.
  const keys = [
    ...new Set(slots.map((slot) => slotLockKey({ ...ref, slot }))),
  ].sort();
  const attempt = () =>
    prisma.$transaction(async (tx) => {
      for (const key of keys) await lockSlot(tx, key);
      return run(tx);
    });
  try {
    try {
      return await attempt();
    } catch (err) {
      // A row a lock-free writer (the today projector) inserted meanwhile
      // aborted the transaction; the retry finds it.
      if (!isP2002(err)) throw err;
      return await attempt();
    }
  } catch (err) {
    if (err instanceof Refused) return err.reason;
    throw err;
  }
}

/**
 * Update the live row `id` under its slot's lock. `change` reads the row as it
 * is under the lock, and null leaves it alone. `extra` runs in the same
 * transaction after the update. `gone` when the row was tombstoned meanwhile,
 * `changedSinceSeen` when it is no longer at `seenVersion`.
 */
export async function updateLiveRow<T>(
  ref: SlotRef & { id: string; slot: Date; seenVersion?: number },
  change: (
    row: MedicationIntakeEvent,
  ) => Prisma.MedicationIntakeEventUpdateManyMutationInput | null,
  extra?: (tx: Tx, before: MedicationIntakeEvent) => Promise<T>,
) {
  return inLockedTx(ref, [ref.slot], async (tx) => {
    const before = await readLiveRow(tx, ref);
    const data = change(before);
    if (data === null) return before;
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: ref.id, userId: ref.userId, deletedAt: null },
      data,
    });
    if (count === 0) throw new Refused("gone");
    await extra?.(tx, before);
    return tx.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: ref.id },
    });
  });
}

/**
 * A take recorded in HealthLog repeats one only Apple Health had recorded:
 * the dose is the person's own record from now on (`dose-rule.ts`, `claim`),
 * so deleting it in Apple Health leaves it. Its time stays. Every writer that
 * answers `alreadyTaken` answers with the row this returns; any other take
 * comes back untouched.
 */
export async function claimTake(
  client: Pick<Tx, "medicationIntakeEvent">,
  row: MedicationIntakeEvent,
  takenVia: IntakeTakenVia,
): Promise<MedicationIntakeEvent> {
  if (row.takenVia !== "APPLE_HEALTH") return row;
  const key = slotLockKey({ ...row, slot: row.scheduledFor });
  return withSlotLock(client, key, async (tx) => {
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: row.id, deletedAt: null, takenVia: "APPLE_HEALTH" },
      data: { takenVia, syncVersion: { increment: 1 } },
    });
    return count === 0
      ? row
      : { ...row, takenVia, syncVersion: row.syncVersion + 1 };
  });
}

/**
 * Move the dose of the live row `id` onto `target`: tombstone it, write the
 * target slot through `write`, then `settle` (stock) in the same
 * transaction. `occupied` when the target slot already holds a take (or the
 * write refused the outcome), and nothing changed; `gone` when the source
 * row was tombstoned meanwhile, `changedSinceSeen` when it is no longer at
 * `seenVersion`.
 */
export async function moveRowToSlot<T>(
  ref: SlotRef & {
    id: string;
    slot: Date;
    target: Date;
    seenVersion?: number;
  },
  write: (tx: Tx) => Promise<ApplyCanonicalSlotWriteResult>,
  settle: (tx: Tx, applied: ApplyCanonicalSlotWriteResult) => Promise<T>,
) {
  return inLockedTx(ref, [ref.slot, ref.target], async (tx) => {
    await readLiveRow(tx, ref);
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: ref.id, userId: ref.userId, deletedAt: null },
      data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
    });
    if (count === 0) throw new Refused("gone");
    const applied = await write(tx);
    if (applied.alreadyTaken || applied.outcomeChangeRefused) {
      throw new Refused("occupied");
    }
    return settle(tx, applied);
  });
}

export function isRowWriteRefusal(value: unknown): value is RowWriteRefusal {
  return (
    value === "gone" || value === "occupied" || value === "changedSinceSeen"
  );
}
