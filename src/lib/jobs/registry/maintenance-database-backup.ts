/**
 * The whole-database dump of the maintenance group, kept beside
 * `maintenance.ts` so that file stays under the size ratchet: the copy that
 * rebuilds a lost server. Locked, so a retry that starts while a run is still
 * dumping waits its turn.
 *
 * Its one send besides the cron is the rare boot refresh
 * (`src/lib/database-backup/client-refresh.ts`), which can wait a poll, so
 * the queue keeps the cron-fed poll instead of the two-second one a
 * scheduled-and-sent queue gets by default.
 */
import {
  DATABASE_BACKUP_CRON,
  DATABASE_BACKUP_QUEUE,
  DATABASE_BACKUP_SEND_OPTIONS,
} from "@/lib/jobs/database-backup-queue";
import { WHOLE_PASS } from "@/lib/jobs/long-pass";
import { CRON_FED_POLL_SECONDS } from "@/lib/jobs/reminder/registrar-shared";

import { defineJob, type JobDefinition } from "./define-job";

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
