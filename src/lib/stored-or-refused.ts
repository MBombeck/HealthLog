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
