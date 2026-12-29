import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueue = vi.hoisted(() => vi.fn());
const findUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jobs/reminder-satisfy", () => ({
  enqueueReminderSatisfy: enqueue,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: findUser },
    measurementReminder: { findMany: async () => [] },
  },
}));

import { satisfyAfterEntry } from "../satisfy-due";

// The entry is stored when this runs: an error here would answer the save
// with a server error and send the person back to enter it a second time.
describe("satisfyAfterEntry", () => {
  beforeEach(() => {
    enqueue.mockReset().mockResolvedValue(undefined);
    findUser.mockReset().mockResolvedValue({ timezone: "UTC" });
  });

  it("does not fail the save when the queue refuses the job", async () => {
    enqueue.mockRejectedValue(new Error("queue is down"));
    await expect(satisfyAfterEntry("u-1")).resolves.toBeUndefined();
  });

  it("still queues the job when resolving here fails", async () => {
    findUser.mockRejectedValue(new Error("database is busy"));
    await expect(satisfyAfterEntry("u-1")).resolves.toBeUndefined();
    expect(enqueue).toHaveBeenCalledWith("u-1");
  });
});
