/**
 * One slot, one writer at a time.
 *
 * Every take, skip and undo of a scheduled dose ends on one row per slot
 * (`userId`, `medicationId`, `scheduledFor`). Without a lock two writers
 * could both read the slot and both act on what they read: a pill box and a
 * Telegram tap each inserted a row, a take that read the slot before an undo
 * committed wrote onto the tombstone and reported success while the dose was
 * gone. Each such write now runs inside one transaction holding a
 * transaction-scoped advisory lock on the slot, and re-reads the slot under
 * it.
 *
 * A caller that is already inside a transaction passes its transaction
 * client and the lock joins it. A caller holding the root client gets a
 * transaction of its own, repeated once when another writer got in its way
 * (`retryLostRace`).
 *
 * The locks of a dose are taken in one order: every slot, sorted, then the
 * medication's stock (`lockMedicationInventory`), then the medication row.
 */
import { Prisma } from "@/generated/prisma/client";
import { classifyRestoreFailure } from "@/lib/export/restore-failure-cause";
import { isP2002 } from "@/lib/prisma-errors";

interface LockableClient {
  $queryRaw?: (query: Prisma.Sql) => Promise<unknown>;
  $transaction?: unknown;
}

export function slotLockKey(input: {
  userId: string;
  medicationId: string;
  slot: Date;
}): string {
  return `intake-slot|${input.userId}|${input.medicationId}|${input.slot.toISOString()}`;
}

/** A deadlock or a serialization failure: Postgres ended this transaction. */
function lostToAnotherWriter(err: unknown): boolean {
  const { code } = classifyRestoreFailure(err);
  return code === "40P01" || code === "40001" || code === "P2034";
}

/**
 * Run a write that opens its own transaction, and once more when another
 * writer undid it: a row inserted meanwhile by one that takes no lock (the
 * today projector), which the second run finds, or a deadlock.
 */
export async function retryLostRace<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!isP2002(err) && !lostToAnotherWriter(err)) throw err;
    return run();
  }
}

/** Take the slot's advisory lock inside the caller's transaction. */
export async function lockSlot(client: unknown, key: string): Promise<void> {
  const c = client as LockableClient;
  if (typeof c.$queryRaw !== "function") return;
  await c.$queryRaw(
    Prisma.sql`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS lock`,
  );
}

/** Take the locks of several slots, in the one order every writer uses. */
export async function lockSlots(
  client: unknown,
  slots: ReadonlyArray<Parameters<typeof slotLockKey>[0]>,
): Promise<void> {
  for (const key of [...new Set(slots.map(slotLockKey))].sort()) {
    await lockSlot(client, key);
  }
}

/**
 * Run `write` holding the slot's lock: in a fresh transaction when `client`
 * is the root client, else in the caller's.
 */
export async function withSlotLock<C, T>(
  client: C,
  key: string,
  write: (tx: C) => Promise<T>,
): Promise<T> {
  const root = client as LockableClient & {
    $transaction?: (fn: (tx: C) => Promise<T>) => Promise<T>;
  };
  if (typeof root.$transaction !== "function") {
    await lockSlot(client, key);
    return write(client);
  }
  return retryLostRace(() =>
    root.$transaction!(async (tx) => {
      await lockSlot(tx, key);
      return write(tx);
    }),
  );
}
