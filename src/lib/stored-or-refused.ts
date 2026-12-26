/**
 * A write inside a transaction that others of the same transaction survive.
 */
import type { Prisma } from "@/generated/prisma/client";
import { isContentRefusal } from "@/lib/prisma-errors";

const SAVEPOINT = "stored_or_refused";

/**
 * Run `write` under a savepoint. False when the database refused what it
 * holds (`isContentRefusal`): the transaction and the locks it took are as
 * they were before. Any other failure is thrown and undoes the transaction,
 * since the same rows may well be stored on the next try.
 */
export async function storedOrRefused(
  tx: Prisma.TransactionClient,
  write: () => Promise<void>,
): Promise<boolean> {
  await tx.$executeRawUnsafe(`SAVEPOINT ${SAVEPOINT}`);
  try {
    await write();
  } catch (err: unknown) {
    if (!isContentRefusal(err)) throw err;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    return false;
  }
  await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${SAVEPOINT}`);
  return true;
}

/**
 * Write `rows` together. Where the database refuses one of them, the rows are
 * halved until it stands alone, so its neighbours land and a page with one bad
 * row costs a few statements more, not one per row. Answers the refused rows.
 *
 * Earlier rows are written first, so of two that name the same record the
 * first still wins. `write` may note what landed only after its last
 * statement: a call that throws has written nothing.
 */
export async function refusedAmong<T>(
  tx: Prisma.TransactionClient,
  rows: readonly T[],
  write: (some: readonly T[]) => Promise<void>,
): Promise<T[]> {
  const refused: T[] = [];
  const pending = rows.length > 0 ? [rows] : [];
  for (let some = pending.pop(); some; some = pending.pop()) {
    const part = some;
    if (await storedOrRefused(tx, () => write(part))) continue;
    if (part.length === 1) {
      refused.push(part[0]!);
      continue;
    }
    const half = Math.ceil(part.length / 2);
    pending.push(part.slice(half), part.slice(0, half));
  }
  return refused;
}
