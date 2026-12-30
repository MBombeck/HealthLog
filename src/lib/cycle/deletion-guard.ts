/**
 * What was derived from the cycle before "delete all cycle data" must not be
 * stored after it: a batch still writing days, a forecast, a sentence a model
 * wrote. Each reads the account's deletion mark first (`cycleDeletionMark`,
 * before anything it derives from) and writes through here. The purge holds
 * the same row lock, so it is either finished, and the mark differs, or it
 * waits and removes what was written.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { withUserRowLock } from "@/lib/user-row-lock";

import { cycleDeletionMark } from "./stored-data";

export type DeletionMark = Date | null;

/** Whether the account still carries `mark`. Ask with its row locked. */
export async function cycleDataStillStands(
  tx: Prisma.TransactionClient,
  userId: string,
  mark: DeletionMark,
): Promise<boolean> {
  const current = await cycleDeletionMark(tx, userId);
  return (current?.getTime() ?? null) === (mark?.getTime() ?? null);
}

/**
 * Run `write` unless all cycle data was deleted since `mark` was read; null
 * says it was, and nothing is written. Everything `write` stores goes through
 * its `tx`.
 */
export function unlessCycleDeleted<T>(
  userId: string,
  mark: DeletionMark,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  client?: Pick<PrismaClient, "$transaction">,
): Promise<T | null> {
  return withUserRowLock(
    userId,
    async (tx) =>
      (await cycleDataStillStands(tx, userId, mark)) ? write(tx) : null,
    client,
  );
}
