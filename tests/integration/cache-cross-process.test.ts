/**
 * A write in one process of a split deployment reaches the cache of
 * another, through a real Postgres LISTEN / NOTIFY: the sending side is a
 * separate session, as a worker's would be.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  __stopCacheInvalidationListenerForTests,
  CACHE_INVALIDATION_CHANNEL,
  startCacheInvalidationListener,
} from "@/lib/cache/cross-process";
import { applyInvalidationNotice } from "@/lib/cache/invalidate";
import {
  __resetAllCachesForTests,
  caches,
  dayCellKey,
} from "@/lib/cache/server-cache";

import { getPrismaClient } from "./setup";

const USER = "user-cross-process";
const cell = dayCellKey(`${USER}|batch|READINESS|en`, "Europe/Berlin");

describe("cache invalidation across processes", () => {
  beforeAll(async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "web");
    __resetAllCachesForTests();
    const listening = await startCacheInvalidationListener(
      process.env.DATABASE_URL,
      applyInvalidationNotice,
      () => applyInvalidationNotice({ op: "all", userId: null }),
    );
    expect(listening).toBe(true);
  });

  afterAll(async () => {
    await __stopCacheInvalidationListenerForTests();
    vi.unstubAllEnvs();
  });

  it("deletes the cell another process's write changed", async () => {
    caches.insightsDerived.set(cell, { grid: "before the night's sync" });
    const payload = JSON.stringify({
      origin: "the-worker",
      op: "measurements",
      userId: USER,
      types: ["SLEEP_DURATION"],
    });
    await getPrismaClient()
      .$executeRaw`SELECT pg_notify(${CACHE_INVALIDATION_CHANNEL}, ${payload})`;
    await vi.waitFor(
      () => expect(caches.insightsDerived.get(cell)).toBeNull(),
      { timeout: 5_000 },
    );
  });
});
