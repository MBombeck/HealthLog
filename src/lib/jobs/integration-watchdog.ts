/**
 * Queues, schedules and handler for the integration watchdog
 * (`src/lib/integrations/watchdog.ts`), followed by the owner's stall notice
 * (`src/lib/sync-stall/notice.ts`), which reads the flags it sets, and once a
 * day by the Telegram webhook retry (`src/lib/telegram-webhook-state.ts`).
 *
 * Two queues rather than one queue with two payloads, so each schedule shows
 * up under its own name in the job ledger. Both passes take the same advisory
 * lock: the daily pass is a superset of the hourly one, and two passes side by
 * side could each open the same incident and page twice.
 */
import type { Job } from "pg-boss";
import { withJobLock } from "@/lib/jobs/job-lock";
import { jobDone, jobFailed, type JobOutcome } from "@/lib/jobs/job-outcome";
import { withBackgroundEvent } from "@/lib/logging/background";
import {
  runIntegrationWatchdog,
  type WatchdogMode,
} from "@/lib/integrations/watchdog";
import { runSyncStallPass } from "@/lib/sync-stall/notice";
import { retryUnreachableTelegramWebhooks } from "@/lib/telegram-webhook-state";

/**
 * The daily pass also tries the Telegram webhook again for every send-only
 * channel: the one daily check of whether a delivery channel can reach back.
 * Its failure is logged and never fails the watchdog.
 */
async function retryTelegramWebhooks(
  mode: WatchdogMode,
  evt: { addWarning: (message: string) => void },
): Promise<{ checked: number; restored: number }> {
  if (mode !== "daily") return { checked: 0, restored: 0 };
  try {
    return await retryUnreachableTelegramWebhooks();
  } catch (err) {
    evt.addWarning(`telegram webhook retry failed: ${err}`);
    return { checked: 0, restored: 0 };
  }
}

const LOCK_KEY = "job:integration-watchdog:pass";

export interface IntegrationWatchdogPayload {
  triggeredAt?: string;
}

function handlerFor(mode: WatchdogMode) {
  return async (
    jobs: Job<IntegrationWatchdogPayload>[],
  ): Promise<JobOutcome> => {
    void jobs;
    return withBackgroundEvent(
      `job.integration_watchdog.${mode}`,
      async (evt) => {
        try {
          const run = await withJobLock(LOCK_KEY, async () => {
            const now = new Date();
            const watchdog = await runIntegrationWatchdog({ mode, now });
            // The owner's stall notice reads the flags this pass just set.
            const stall = await runSyncStallPass(now);
            const telegram = await retryTelegramWebhooks(mode, evt);
            return { watchdog, stall, telegram };
          });
          if (!run.ran) return jobDone({ already_running: 1 });
          const s = run.result.watchdog;
          const stall = run.result.stall;
          evt.addMeta("integration_watchdog", s);
          evt.addMeta("sync_stall", stall);
          evt.addMeta("telegram_webhook_retry", run.result.telegram);
          return jobDone({
            stall_devices_flagged: stall.devicesFlagged,
            stall_notices_sent: stall.sent,
            stall_notices_failed: stall.failed,
            users_scanned: s.usersScanned,
            users_failed: s.usersFailed,
            considered: s.connectionsConsidered,
            silences_flagged: s.silencesFlagged,
            incidents_opened: s.incidentsOpened,
            incidents_closed: s.incidentsClosed,
            notified: s.notified,
            first_run: s.firstRun ? 1 : 0,
          });
        } catch (err) {
          evt.addWarning(`integration watchdog failed: ${err}`);
          return jobFailed("integration watchdog pass failed", err);
        }
      },
    );
  };
}

export const handleIntegrationWatchdogHourly = handlerFor("hourly");
export const handleIntegrationWatchdogDaily = handlerFor("daily");
