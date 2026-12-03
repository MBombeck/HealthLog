import { beforeEach, describe, expect, it, vi } from "vitest";

const { syncUserActivity, enqueueReminderSatisfy, isReauthRequired } =
  vi.hoisted(() => ({
    syncUserActivity: vi.fn(),
    enqueueReminderSatisfy: vi.fn(async () => {}),
    isReauthRequired: vi.fn(async () => false),
  }));

vi.mock("@/lib/withings/sync-activity", () => ({ syncUserActivity }));
vi.mock("@/lib/jobs/reminder-satisfy", () => ({ enqueueReminderSatisfy }));
vi.mock("@/lib/integrations/status", () => ({ isReauthRequired }));
vi.mock("../shared", () => ({ getWorkerPrisma: () => ({}) }));

import { handleWithingsActivitySync } from "../withings-sync";

type Job = Parameters<typeof handleWithingsActivitySync>[0][number];
const job = { data: { userId: "u1" } } as Job;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("handleWithingsActivitySync: unchanged re-read", () => {
  it("reports nothing synced and wakes no reminder pass when no row changed", async () => {
    syncUserActivity.mockResolvedValue(0);
    const outcome = await handleWithingsActivitySync([job]);
    expect(outcome.did).toMatchObject({
      measurements_imported: 0,
      users_complete: 1,
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(enqueueReminderSatisfy).not.toHaveBeenCalled();
  });

  it("enqueues the reminder pass when a row changed", async () => {
    syncUserActivity.mockResolvedValue(1);
    const outcome = await handleWithingsActivitySync([job]);
    expect(outcome.did).toMatchObject({ measurements_imported: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(enqueueReminderSatisfy).toHaveBeenCalledWith("u1");
  });
});
