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
import { keepReplacedOutcome } from "@/lib/medications/scheduling/replaced-outcome";
import type { ApplyCanonicalSlotWriteResult } from "@/lib/medications/scheduling/slot-upsert";

type Tx = Prisma.TransactionClient;

interface SlotRef {
  userId: string;
  medicationId: string;
}

/** What a by-id write changes. A key set, or cleared, names a new outcome. */
type RowChange = Omit<
  Prisma.MedicationIntakeEventUpdateManyMutationInput,
  "idempotencyKey"
> & { idempotencyKey?: string | null };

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
 * is under the lock, and null leaves it alone. A change that sets the key
 * replaces the outcome the row held, which is kept (`replaced-outcome.ts`).
 * `extra` runs in the same transaction after the update. `gone` when the row was tombstoned meanwhile,
 * `changedSinceSeen` when it is no longer at `seenVersion`.
 */
export async function updateLiveRow<T>(
  ref: SlotRef & { id: string; slot: Date; seenVersion?: number },
  change: (
    row: MedicationIntakeEvent,
    tx: Tx,
  ) => RowChange | null | Promise<RowChange | null>,
  extra?: (tx: Tx, before: MedicationIntakeEvent) => Promise<T>,
) {
  return inLockedTx(ref, [ref.slot], async (tx) => {
    const before = await readLiveRow(tx, ref);
    const data = await change(before, tx);
    if (data === null) return before;
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: ref.id, userId: ref.userId, deletedAt: null },
      data,
    });
    if (count === 0) throw new Refused("gone");
    if (data.idempotencyKey !== undefined) {
      await keepReplacedOutcome(tx, before, data.idempotencyKey);
    }
    await extra?.(tx, before);
    return tx.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: ref.id },
    });
  });
}

/**
 * The recorded take a new one repeats, as it is under the slot's lock, or null
 * when it was undone since the caller read it: nobody is told `alreadyTaken`
 * about a dose that is gone. A take only Apple Health had recorded is the
 * person's own from now on (`dose-rule.ts`, `claim`), its time stays, and
 * deleting it in Apple Health leaves it.
 */
export async function claimTake(
  client: Pick<Tx, "medicationIntakeEvent">,
  row: MedicationIntakeEvent,
  takenVia: IntakeTakenVia,
): Promise<MedicationIntakeEvent | null> {
  const key = slotLockKey({ ...row, slot: row.scheduledFor });
  return withSlotLock(client, key, async (tx) => {
    const held = await tx.medicationIntakeEvent.findFirst({
      where: { id: row.id, deletedAt: null },
    });
    if (!held || held.takenAt === null || held.skipped) return null;
    if (held.takenVia !== "APPLE_HEALTH") return held;
    return tx.medicationIntakeEvent.update({
      where: { id: held.id },
      data: { takenVia, syncVersion: { increment: 1 } },
    });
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
    const source = await readLiveRow(tx, ref);
    const { count } = await tx.medicationIntakeEvent.updateMany({
      where: { id: ref.id, userId: ref.userId, deletedAt: null },
      data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
    });
    if (count === 0) throw new Refused("gone");
    const applied = await write(tx);
    if (applied.alreadyTaken || applied.outcomeChangeRefused) {
      throw new Refused("occupied");
    }
    // A repeat under the dose's key finds it where it is now.
    await keepReplacedOutcome(
      tx,
      source,
      applied.row.idempotencyKey,
      applied.row,
    );
    return settle(tx, applied);
  });
}

export function isRowWriteRefusal(value: unknown): value is RowWriteRefusal {
  return (
    value === "gone" || value === "occupied" || value === "changedSinceSeen"
  );
}
