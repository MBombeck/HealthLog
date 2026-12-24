/**
 * The Telegram webhook refresh at worker start: an address or secret that
 * changed with the restart, or a registration an older release made, is put
 * right before the next reminder carries buttons. Detached, so a Telegram that
 * does not answer never holds the boot; the hourly watchdog is the retry. Only
 * this pass takes a bot whose webhook stands at another address.
 */
import { trackBackgroundTask } from "@/lib/logging/background-tasks";
import { runDetached } from "@/lib/logging/detached";

import { workerLog } from "./shared";

export async function startTelegramWebhookRefresh(): Promise<void> {
  trackBackgroundTask(
    runDetached(async () => {
      const { refreshTelegramWebhooks } =
        await import("@/lib/telegram-webhook-state");
      const result = await refreshTelegramWebhooks({ takeOver: true });
      if (result.restored + result.marked > 0) {
        workerLog(
          "info",
          `[telegram-webhook-refresh] checked=${result.checked} restored=${result.restored} marked=${result.marked}`,
        );
      }
    }).catch((err) => {
      workerLog(
        "error",
        "[telegram-webhook-refresh] failed; the hourly pass tries again",
        err,
      );
    }),
  );
}
