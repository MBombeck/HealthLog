/**
 * The registrar's boot-time decisions that reach pg-boss on every instance:
 * how often an idle worker polls, which queues wake their workers by NOTIFY,
 * and which retired queues are removed.
 */
import type { PgBoss } from "pg-boss";
import { describe, expect, it, vi } from "vitest";

const queryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/lib/db", () => ({
  prisma: { $executeRaw: vi.fn().mockResolvedValue(0), $queryRaw: queryRaw },
}));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));

import { jobDone } from "@/lib/jobs/job-outcome";
import {
  CRON_FED_POLL_SECONDS,
  createAndSchedule,
  createAndWork,
  retireQueues,
} from "../registrar-shared";

function fakeBoss() {
  return {
    createQueue: vi.fn().mockResolvedValue(undefined),
    updateQueue: vi.fn().mockResolvedValue(undefined),
    schedule: vi.fn().mockResolvedValue(undefined),
    work: vi.fn().mockResolvedValue("worker-id"),
    unschedule: vi.fn().mockResolvedValue(undefined),
    deleteQueue: vi.fn().mockResolvedValue(undefined),
    notifyWorker: vi.fn(),
  };
}

const handler = async () => jobDone({ jobs: 1 });

function pollOf(boss: ReturnType<typeof fakeBoss>, queue: string) {
  const call = boss.work.mock.calls.find((c) => c[0] === queue);
  return (call?.[1] as { pollingIntervalSeconds?: number })
    .pollingIntervalSeconds;
}

describe("idle polling", () => {
  it("polls slowly on a queue only its cron feeds, at pg-boss's default otherwise", async () => {
    const boss = fakeBoss();
    await createAndSchedule(
      boss as never,
      ["test-cron-only", "pr-detection", "test-send-only"],
      [
        ["test-cron-only", "0 3 * * *"],
        // Scheduled, and sent per account on every ingest.
        ["pr-detection", "*/30 * * * *"],
      ],
    );
    for (const queue of ["test-cron-only", "pr-detection", "test-send-only"]) {
      await createAndWork(
        boss as never,
        queue,
        { localConcurrency: 1 },
        handler,
      );
    }
    expect(pollOf(boss, "test-cron-only")).toBe(CRON_FED_POLL_SECONDS);
    expect(pollOf(boss, "pr-detection")).toBeUndefined();
    expect(pollOf(boss, "test-send-only")).toBeUndefined();
  });

  it("keeps a poll the binding names", async () => {
    const boss = fakeBoss();
    await createAndSchedule(
      boss as never,
      ["test-named-poll"],
      [["test-named-poll", "0 4 * * *"]],
    );
    await createAndWork(
      boss as never,
      "test-named-poll",
      { localConcurrency: 1, pollingIntervalSeconds: 5 },
      handler,
    );
    expect(pollOf(boss, "test-named-poll")).toBe(5);
  });
});

/** The fake as the registrar's parameter type, for the cases below. */
function asBoss(fake: ReturnType<typeof fakeBoss>): PgBoss {
  return fake as unknown as PgBoss;
}

describe("wake by NOTIFY", () => {
  it("creates every queue with notify", async () => {
    const boss = fakeBoss();
    await createAndSchedule(asBoss(boss), ["test-a", "test-b"], []);
    for (const call of boss.createQueue.mock.calls) {
      expect(call[1]).toMatchObject({ notify: true });
    }
    expect(boss.createQueue).toHaveBeenCalledTimes(2);
  });

  it("switches an existing queue that lacks the flag, and only that one", async () => {
    const boss = fakeBoss();
    queryRaw.mockResolvedValueOnce([{ name: "test-old" }]);
    await createAndSchedule(asBoss(boss), ["test-old", "test-new"], []);
    expect(boss.updateQueue).toHaveBeenCalledWith("test-old", {
      notify: true,
    });
    expect(
      boss.updateQueue.mock.calls.filter((c) => c[0] === "test-new"),
    ).toEqual([]);
  });

  it("does not fail the boot when the flag cannot be read or set", async () => {
    const boss = fakeBoss();
    queryRaw.mockRejectedValueOnce(new Error("permission denied"));
    await expect(
      createAndSchedule(asBoss(boss), ["test-x"], []),
    ).resolves.toBeUndefined();
    queryRaw.mockResolvedValueOnce([{ name: "test-y" }]);
    boss.updateQueue.mockRejectedValueOnce(new Error("locked"));
    await expect(
      createAndSchedule(asBoss(boss), ["test-y"], []),
    ).resolves.toBeUndefined();
  });

  it("fetches again right after a run, whether it succeeded or threw", async () => {
    const boss = fakeBoss();
    await createAndWork(asBoss(boss), "test-drain", {}, handler);
    const bound = boss.work.mock.calls[0]?.[2] as (
      jobs: unknown[],
    ) => Promise<unknown>;
    await bound([{ id: "job-1", data: {} }]);
    expect(boss.notifyWorker).toHaveBeenCalledWith("worker-id");

    const failing = fakeBoss();
    await createAndWork(asBoss(failing), "test-drain-fail", {}, async () => {
      throw new Error("boom");
    });
    const boundFailing = failing.work.mock.calls[0]?.[2] as (
      jobs: unknown[],
    ) => Promise<unknown>;
    await expect(boundFailing([{ id: "job-2", data: {} }])).rejects.toThrow(
      "boom",
    );
    expect(failing.notifyWorker).toHaveBeenCalledWith("worker-id");
  });
});

describe("retireQueues", () => {
  it("removes the schedule before the queue, and one failure does not stop the rest", async () => {
    const boss = fakeBoss();
    const order: string[] = [];
    boss.unschedule.mockImplementation(async (name: string) => {
      order.push(`unschedule:${name}`);
    });
    boss.deleteQueue.mockImplementation(async (name: string) => {
      order.push(`delete:${name}`);
      if (name === "old-a") throw new Error("locked");
    });
    await expect(
      retireQueues(asBoss(boss), ["old-a", "old-b"]),
    ).resolves.toBeUndefined();
    expect(order).toEqual([
      "unschedule:old-a",
      "delete:old-a",
      "unschedule:old-b",
      "delete:old-b",
    ]);
  });
});
