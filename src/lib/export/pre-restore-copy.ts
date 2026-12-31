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
 *
 * So the copy can belong to a later start of the same restore, and a commit
 * whose answer was lost looks like a failure from here. Both are asked of the
 * restore job's row ({@link RestoreClaim}) before the copy is written over or
 * dropped. A copy kept without need goes with its window; one dropped wrongly
 * was the only way back.
 */
import { setTimeout as sleep } from "node:timers/promises";

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { writeAccountCopy } from "@/lib/export/account-copy";
import { BACKED_UP_MODELS } from "@/lib/export/backup-plan";
import { PRE_RESTORE_BACKUP_TYPE_PREFIX } from "@/lib/export/pre-restore-copy-type";
import { BACKED_UP_CHILD_MODELS } from "@/lib/export/restore-target";
import {
  listForeignKeys,
  type ForeignKeyRow,
} from "@/lib/export/tenant-boundary";
import { logCaught } from "@/lib/logging/signal";
import { ownValue } from "@/lib/own-key";

/**
 * How a restore stands, asked of its job's row. `open`: this start still owns
 * the job and nothing has committed, and the row stays locked so until the
 * asking transaction ends. `committed`: this start's data is in the account.
 * `released`: the job was given to another start, so this one never committed
 * and never will. `unknown`: nothing says.
 */
export type RestoreClaimState = "open" | "committed" | "released" | "unknown";
export type RestoreClaim = (
  tx: Prisma.TransactionClient,
) => Promise<RestoreClaimState>;

/**
 * Store `userId`'s whole record as the `PRE_RESTORE_<ms>` copy. With a claim,
 * only while it is open: a worker that comes back after its job was given
 * away would otherwise put the restored state where the state before it was.
 */
export async function takePreRestoreCopy(
  prisma: PrismaClient,
  userId: string,
  requestedAt: Date,
  claim?: RestoreClaim,
): Promise<{ id: string }> {
  const type = `${PRE_RESTORE_BACKUP_TYPE_PREFIX}${requestedAt.getTime()}`;
  return writeAccountCopy(
    prisma,
    userId,
    type,
    claim &&
      (async (tx) => {
        if ((await claim(tx)) !== "open") {
          throw new Error("The restore was released and keeps no copy");
        }
      }),
  );
}

/** The names the Prisma client queries a model's table with. */
interface RuntimeModels {
  _runtimeDataModel?: { models: Record<string, { dbName: string | null }> };
}

/**
 * Models a background pass writes to every few minutes to note that it ran.
 * Only a row that came or went counts there; a note about the last look at a
 * document folder would otherwise keep a long copy from ever standing.
 */
const COUNTED_ONLY: ReadonlySet<string> = new Set(["DocumentFolderSource"]);

/**
 * One row that differs once any row of any backed-up model of the account
 * was written, changed or removed. Read from `xmin`, the transaction that
 * wrote the row as it stands, because many of these tables carry no
 * `updated_at` and a raw update need not move it.
 *
 * The table names come from the Prisma data model and the catalogue, and each
 * is held to `[a-z0-9_]` before it is spliced; the account is bound.
 */
function markSql(
  tableOf: (model: string) => string,
  keys: readonly ForeignKeyRow[],
): string {
  const parts = BACKED_UP_MODELS.map((model) => {
    const table = tableOf(model);
    const parentModel = ownValue(BACKED_UP_CHILD_MODELS, model);
    let owned = "t.user_id = $1";
    if (parentModel) {
      const parent = tableOf(parentModel);
      const key = keys.find((k) => k.child === table && k.parent === parent);
      if (!key) throw new Error(`No foreign key from ${table} to ${parent}`);
      owned = `t."${key.child_col}" IN (SELECT p."${key.parent_col}" FROM "${parent}" p WHERE p.user_id = $1)`;
    }
    const stamps = COUNTED_ONLY.has(model)
      ? ""
      : ", MAX(t.xmin::text::bigint), SUM(t.xmin::text::bigint)";
    return `(SELECT concat_ws(':', COUNT(*)${stamps}) FROM "${table}" t WHERE ${owned})`;
  });
  // An array: a function call takes at most a hundred arguments.
  return `SELECT array_to_string(ARRAY[${parts.join(", ")}], ' ') AS mark`;
}

/**
 * What the account's record looks like right now to everyone but a restore
 * that is still running: any row written, changed or removed since gives
 * another mark. The account's settings are not in it; they sit on the user
 * row, which every sign-in and sync writes.
 *
 * In a transaction of its own for the statement limit: the one a request gets
 * is too short for an account of millions of readings on a slow disk.
 */
export async function accountMark(
  prisma: PrismaClient,
  userId: string,
  timeoutMs: number,
): Promise<string> {
  const models = (prisma as RuntimeModels)._runtimeDataModel?.models ?? {};
  const tableOf = (model: string): string => {
    const table = ownValue(models, model)?.dbName;
    if (!table || !/^[a-z_][a-z0-9_]*$/.test(table)) {
      // Never narrower than the plan: a table left out is a change unseen.
      throw new Error(`No table name for backed-up model "${model}"`);
    }
    return table;
  };
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`;
      const sql = markSql(tableOf, await listForeignKeys(tx));
      const [row] = await tx.$queryRawUnsafe<Array<{ mark: string }>>(
        sql,
        userId,
      );
      return row!.mark;
    },
    { maxWait: 10_000, timeout: timeoutMs },
  );
}

/** How long the question may wait for a commit that is still under way. */
const SETTLE_TIMEOUT_MS = 60_000;

/**
 * The pool can hand out the connection that was just cut once more, and a
 * database that restarts is back within seconds, so the question is repeated.
 */
const SETTLE_PAUSES_MS = [500, 5_000];

/**
 * After an error, what became of the restore; the copy goes only when it is
 * certain that nothing was replaced and that the copy is this start's own.
 *
 * A commit whose answer was lost reads as an error here, and the transaction
 * may even still be committing. The claim answers for both: it locks the job's
 * row, which the restore's transaction holds from its last write until it has
 * ended. Without a job there is only `commitSent`, whether the transaction got
 * as far as its commit: if it did not, it was rolled back.
 */
export async function settleFailedRestore(
  prisma: PrismaClient,
  copyId: string,
  commitSent: boolean,
  claim?: RestoreClaim,
): Promise<RestoreClaimState> {
  for (let tries = 0; ; tries++) {
    try {
      return await prisma.$transaction(
        async (client) => {
          const state = claim
            ? await claim(client)
            : commitSent
              ? "unknown"
              : "open";
          if (state === "open") {
            await client.dataBackup.deleteMany({ where: { id: copyId } });
          }
          return state;
        },
        { maxWait: 10_000, timeout: SETTLE_TIMEOUT_MS },
      );
    } catch (err) {
      const pause = SETTLE_PAUSES_MS[tries];
      if (pause === undefined) {
        logCaught("backup.restore.outcome_unread", err);
        return "unknown";
      }
      await sleep(pause);
    }
  }
}
