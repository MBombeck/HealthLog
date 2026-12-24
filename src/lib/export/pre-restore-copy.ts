/**
 * The account copy a restore takes before it replaces anything.
 *
 * A restore deletes everything the account gained since the copy it reads.
 * Like a data wipe (`src/lib/account-deletion/pre-wipe-copy.ts`), it stores the
 * present state first, through the same writer and as a copy of its own, so a
 * restore of the wrong copy, or from the wrong day, can itself be undone. The
 * account-deletion purge deletes it once `preRestoreCopyDays` have passed; a
 * data wipe takes it along, because the person asked for the record to go.
 *
 * Named after the moment the restore was asked for, not the moment the copy is
 * written: a restore interrupted by a restart runs again under the same name
 * and replaces its own copy instead of leaving a second one. Only one that never
 * committed runs again (`recordCommit`), so what it copies is still the state
 * from before the restore.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { writeAccountCopy } from "@/lib/export/account-copy";
import { PRE_RESTORE_BACKUP_TYPE_PREFIX } from "@/lib/export/pre-restore-copy-type";
import { logCaught } from "@/lib/logging/signal";

/** Store `userId`'s whole record as the `PRE_RESTORE_<ms>` copy. */
export async function takePreRestoreCopy(
  prisma: PrismaClient,
  userId: string,
  requestedAt: Date,
): Promise<{ id: string }> {
  const type = `${PRE_RESTORE_BACKUP_TYPE_PREFIX}${requestedAt.getTime()}`;
  return writeAccountCopy(prisma, userId, type);
}

/**
 * What an account's readings look like right now, deleted ones included: any
 * reading written, changed or removed since gives another mark.
 */
export async function readingsMark(
  db: Pick<PrismaClient, "$queryRaw">,
  userId: string,
): Promise<string> {
  const [row] = await db.$queryRaw<Array<{ mark: string }>>`
    SELECT concat_ws(' ', COUNT(*), MAX(updated_at), SUM(EXTRACT(EPOCH FROM updated_at))) AS mark
    FROM measurements WHERE user_id = ${userId}
  `;
  return row!.mark;
}

/** The restore did not happen, so the copy kept for undoing it has no use. */
export async function dropPreRestoreCopy(
  prisma: PrismaClient,
  id: string,
): Promise<void> {
  await prisma.dataBackup
    .delete({ where: { id } })
    .catch((err) => logCaught("backup.restore.copy_cleanup", err));
}
