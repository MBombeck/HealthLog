/**
 * A dump this server can take back, written at boot when the newest one on
 * disk could not be.
 *
 * From 1.49.0 to 1.50.x the image carried only the PostgreSQL 19 client, so
 * every dump of a Postgres 16 server was written by `pg_dump` 19. Its archive
 * restores only into 17 or newer: `pg_restore` 19 sets `transaction_timeout`,
 * which 16 does not have (#1431). The image now carries the 16 client too and
 * picks the oldest client that is not older than the server, so the next
 * nightly dump is right. Until that night the newest dump on disk is one the
 * same server cannot restore.
 *
 * So the worker looks once per boot: when the newest good dump in
 * `DB_BACKUP_DIR` was written by a client newer than the one this image now
 * picks for the server, it sends the nightly job straight away. That is the
 * scheduled path whole (ledger row, off-host copy, retention), not a second
 * way of dumping. The check settles itself: after that run the newest dump
 * carries the fitting client, and later boots send nothing.
 *
 * Older dumps keep their manifest, which names the `pg_dump` that wrote them;
 * `db-restore` reads it and picks a `pg_restore` no older than that, so a
 * restore of an old dump into a server it does not fit says so by majors.
 *
 * Nothing is sent without a directory that survives the container (the dumps
 * then live off-host only, and the nightly run replaces the newest one), with
 * the dumps switched off, or when a side cannot be read.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import {
  DATABASE_BACKUP_QUEUE,
  DATABASE_BACKUP_SEND_OPTIONS,
} from "@/lib/jobs/database-backup-queue";

import {
  backupDirectoryStatus,
  clientMajorFromVersionLine,
  databaseBackupEnabled,
  installedClients,
  isGoodSet,
  listDumpSets,
  pickClient,
  readManifestFile,
  resolveBackupDir,
  serverMajorFromVersionNum,
} from "./dump-core.mjs";

/**
 * One key and an hour's slot, so the send of a second instance booting in the
 * same hour is absorbed. The queue keeps pg-boss's `standard` policy, under
 * which a key alone deduplicates nothing; only the slot (`singletonSeconds`)
 * carries a unique index there.
 */
export const CLIENT_REFRESH_SINGLETON_KEY = "client-refresh";

/**
 * Whether a fresh dump is due: the client the image picks for the server is
 * older than the one that wrote the newest dump, and not older than the
 * server. Any side unknown answers false.
 */
export function freshDumpDue(input: {
  newestDumpClientMajor: number | null;
  serverMajor: number | null;
  pickedClientMajor: number | null;
}): boolean {
  const { newestDumpClientMajor, serverMajor, pickedClientMajor } = input;
  if (
    newestDumpClientMajor === null ||
    serverMajor === null ||
    pickedClientMajor === null
  ) {
    return false;
  }
  return (
    pickedClientMajor >= serverMajor &&
    pickedClientMajor < newestDumpClientMajor
  );
}

export interface ClientRefreshDeps {
  env?: Record<string, string | undefined>;
  persistent?: (dir: string) => boolean;
  serverVersionNum?: () => Promise<number | null>;
  clients?: () => Promise<{ path: string; versionLine: string | null }[]>;
  send?: (
    queue: string,
    data: object,
    options: object,
  ) => Promise<string | null>;
}

async function readServerVersionNum(
  prisma: Pick<PrismaClient, "$queryRaw">,
): Promise<number | null> {
  const rows = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT current_setting('server_version_num')::int AS n`;
  return typeof rows[0]?.n === "number" ? rows[0].n : null;
}

/**
 * Send one nightly dump now when the newest one on disk was written by a
 * client newer than the one this image picks for the server.
 */
export async function enqueueDumpWithFittingClient(
  deps: ClientRefreshDeps = {},
): Promise<{ enqueued: boolean; reason: string }> {
  const env = deps.env ?? process.env;
  if (!databaseBackupEnabled(env)) return { enqueued: false, reason: "off" };
  const dir = resolveBackupDir(env);
  const persistent =
    deps.persistent ?? ((d: string) => backupDirectoryStatus(d).persistent);
  if (!persistent(dir)) return { enqueued: false, reason: "no_directory" };

  const newest = listDumpSets(dir).find(isGoodSet);
  if (!newest?.manifest) return { enqueued: false, reason: "no_dump" };
  let dumpClientMajor: number | null;
  try {
    const manifest = await readManifestFile(newest.manifest);
    dumpClientMajor = clientMajorFromVersionLine(manifest.postgres?.pgDump);
  } catch {
    return { enqueued: false, reason: "unreadable_manifest" };
  }

  const [versionNum, clients] = await Promise.all([
    (deps.serverVersionNum ?? (() => readServerVersionNum(defaultPrisma)))(),
    (deps.clients ?? (() => installedClients("pg_dump", env)))(),
  ]);
  const serverMajor = serverMajorFromVersionNum(versionNum);
  const picked = pickClient(clients, serverMajor);
  if (
    !freshDumpDue({
      newestDumpClientMajor: dumpClientMajor,
      serverMajor,
      pickedClientMajor: picked?.major ?? null,
    })
  ) {
    return { enqueued: false, reason: "fits" };
  }

  const send =
    deps.send ??
    ((queue: string, data: object, options: object) => {
      const boss = getGlobalBoss();
      return boss ? boss.send(queue, data, options) : Promise.resolve(null);
    });
  const id = await send(
    DATABASE_BACKUP_QUEUE,
    {},
    {
      ...DATABASE_BACKUP_SEND_OPTIONS,
      singletonKey: CLIENT_REFRESH_SINGLETON_KEY,
      singletonSeconds: 3600,
    },
  );
  return { enqueued: id !== null, reason: "client_newer_than_server" };
}
