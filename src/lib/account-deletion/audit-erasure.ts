/**
 * Deleting audit rows with the data they describe.
 *
 * `audit_logs` is append-only for the app's database role (migration 0569): a
 * plain DELETE is refused, and the rows go through functions of the database
 * owner that ask for a mark first. `audit_logs_erase_account` erases only an
 * account whose `deletion_requested_at` is set, `audit_logs_erase_all`
 * (migration 0585) only while every account carries it. An account whose
 * window is running has the mark; for the others it is set here and taken
 * back in the same transaction, so nobody outside ever sees it.
 */
import type { Prisma } from "@/generated/prisma/client";

type Tx = Pick<Prisma.TransactionClient, "$queryRaw" | "user">;

/** Set the mark where it is missing, run `erase`, take exactly those back. */
async function whileMarkedForDeletion(
  tx: Tx,
  accounts: Prisma.UserWhereInput,
  erase: () => Promise<{ count: number }[]>,
): Promise<number> {
  const mark = new Date();
  await tx.user.updateMany({
    where: { ...accounts, deletionRequestedAt: null },
    data: { deletionRequestedAt: mark },
  });
  const [row] = await erase();
  // A real deletion request always carries the end of its window.
  await tx.user.updateMany({
    where: { ...accounts, deletionRequestedAt: mark, deletionPurgeAt: null },
    data: { deletionRequestedAt: null },
  });
  return row.count;
}

/** Erase every audit row of one account; answers how many. */
export function eraseAccountAuditLog(tx: Tx, userId: string): Promise<number> {
  return whileMarkedForDeletion(
    tx,
    { id: userId },
    () =>
      tx.$queryRaw<
        { count: number }[]
      >`SELECT "audit_logs_erase_account"(${userId}) AS "count"`,
  );
}

/** Erase the whole audit log, rows without an account included. */
export function eraseWholeAuditLog(tx: Tx): Promise<number> {
  return whileMarkedForDeletion(
    tx,
    {},
    () =>
      tx.$queryRaw<
        { count: number }[]
      >`SELECT "audit_logs_erase_all"() AS "count"`,
  );
}
