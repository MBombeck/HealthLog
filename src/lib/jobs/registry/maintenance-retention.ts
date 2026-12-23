/**
 * Retention jobs and the whole-database dump of the maintenance group, kept
 * beside `maintenance.ts` so that file stays under the size ratchet, in one
 * module so the registry graph stays inside its budget. Each retention job is
 * a daily keyless prune: bounded, idempotent deletes, single-flight, and the
 * next night's tick is the retry (`cronIsTheRetry`).
 */
import {
  DATABASE_BACKUP_CRON,
  DATABASE_BACKUP_QUEUE,
  DATABASE_BACKUP_SEND_OPTIONS,
} from "@/lib/jobs/database-backup-queue";
import {
  LEDGER_RETENTION_CLEANUP_CRON,
  LEDGER_RETENTION_CLEANUP_QUEUE,
} from "@/lib/jobs/ledger-retention-cleanup-queue";
import { WHOLE_PASS } from "@/lib/jobs/long-pass";
import {
  CRON_FED_POLL_SECONDS,
  cronIsTheRetry,
} from "@/lib/jobs/reminder/registrar-shared";

import { defineJob, type JobDefinition } from "./define-job";
import { MAINTENANCE_WALLET_JOBS } from "./maintenance-wallet";

export const MAINTENANCE_RETENTION_JOBS: readonly JobDefinition[] = [
  // The Telegram reminder and Coach usage ledgers.
  defineJob({
    queue: LEDGER_RETENTION_CLEANUP_QUEUE,
    cron: LEDGER_RETENTION_CLEANUP_CRON,
    scheduleOptions: cronIsTheRetry,
    work: { localConcurrency: 1 },
    load: async () =>
      (await import("@/lib/jobs/ledger-retention-cleanup"))
        .handleLedgerRetentionCleanup,
  }),
  // The Apple Wallet pass queues, which carry their withdrawn passes' retention.
  ...MAINTENANCE_WALLET_JOBS,
];

/**
 * The whole-database dump: the copy that rebuilds a lost server. Locked, so a
 * retry that starts while a run is still dumping waits its turn. Its one send
 * besides the cron is the rare boot refresh
 * (`src/lib/database-backup/client-refresh.ts`), which can wait a poll, so the
 * queue keeps the cron-fed poll instead of the two-second one a
 * scheduled-and-sent queue gets by default.
 */
export const MAINTENANCE_DATABASE_BACKUP_JOBS: readonly JobDefinition[] = [
  defineJob({
    queue: DATABASE_BACKUP_QUEUE,
    cron: DATABASE_BACKUP_CRON,
    scheduleOptions: DATABASE_BACKUP_SEND_OPTIONS,
    work: {
      localConcurrency: 1,
      pollingIntervalSeconds: CRON_FED_POLL_SECONDS,
    },
    lock: () => WHOLE_PASS,
    load: async () =>
      (await import("@/lib/jobs/reminder/backup-handlers"))
        .handleDatabaseBackup,
  }),
];
