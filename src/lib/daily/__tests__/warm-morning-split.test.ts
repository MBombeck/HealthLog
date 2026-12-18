import { afterEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique } } }));

import { warmDailyMorning } from "../morning-load";

afterEach(() => {
  vi.unstubAllEnvs();
  findUnique.mockClear();
});

describe("warmDailyMorning in a split deployment", () => {
  it("warms nothing in a worker that answers no requests", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "worker");
    expect(await warmDailyMorning("u1", "2026-06-02")).toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("warms in a process that answers requests", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "all");
    await warmDailyMorning("u1", "2026-06-02");
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
