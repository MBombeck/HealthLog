/**
 * The Telegram webhook refresh runs where it has to: at worker start, which is
 * what repairs a setup after an update or a changed address or secret, and
 * with every watchdog pass. A refresh that throws never fails the watchdog.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock("@/lib/telegram-webhook-state", () => ({
  refreshTelegramWebhooks: refresh,
}));
vi.mock("@/lib/jobs/job-lock", () => ({
  withJobLock: async (_key: string, run: () => Promise<unknown>) => ({
    ran: true,
    result: await run(),
  }),
}));
vi.mock("@/lib/integrations/watchdog", () => ({
  runIntegrationWatchdog: vi.fn(async () => ({})),
}));
vi.mock("@/lib/sync-stall/notice", () => ({
  runSyncStallPass: vi.fn(async () => ({})),
}));

import {
  handleIntegrationWatchdogDaily,
  handleIntegrationWatchdogHourly,
} from "@/lib/jobs/integration-watchdog";
import { INTEGRATION_SYNC_GROUP } from "@/lib/jobs/registry/integration-sync";

beforeEach(() => {
  refresh.mockReset().mockResolvedValue({ checked: 0, restored: 0, marked: 0 });
});

describe("the Telegram webhook refresh", () => {
  it("runs once at worker start, and takes the bot over then", async () => {
    const pass = INTEGRATION_SYNC_GROUP.discovery?.find(
      (entry) => entry.name === "telegram-webhook-refresh",
    );
    await pass?.run();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(refresh).toHaveBeenCalledWith({ takeOver: true });
  });

  it.each([
    ["hourly", handleIntegrationWatchdogHourly],
    ["daily", handleIntegrationWatchdogDaily],
  ])("runs with the %s pass and cannot fail it", async (_mode, handle) => {
    refresh.mockRejectedValue(new Error("down"));
    const outcome = await handle([]);
    expect(refresh.mock.calls).toEqual([[]]);
    expect(outcome).toMatchObject({ ok: true });
  });
});
