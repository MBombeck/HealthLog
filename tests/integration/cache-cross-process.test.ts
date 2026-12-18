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
const heard = vi.fn(applyInvalidationNotice);
const cell = dayCellKey(`${USER}|batch|READINESS|en`, "Europe/Berlin");

describe("cache invalidation across processes", () => {
  beforeAll(async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "web");
    __resetAllCachesForTests();
    const listening = await startCacheInvalidationListener(
      process.env.DATABASE_URL,
      heard,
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

  it("carries a write in another process through to this one's cache", async () => {
    caches.insightsDerived.set(cell, { grid: "before the night's sync" });
    // A second instance of the invalidation modules, as another process has:
    // its notices carry another origin, so this process's listener applies them.
    vi.resetModules();
    const other = await import("@/lib/cache/invalidate");
    heard.mockClear();
    other.invalidateUserMeasurements(USER, { types: ["SLEEP_DURATION"] });
    // The other instance deleted its own cells at once; what proves the pipe
    // is this process hearing the notice it sent.
    await vi.waitFor(
      () =>
        expect(heard).toHaveBeenCalledWith(
          expect.objectContaining({
            op: "measurements",
            userId: USER,
            types: ["SLEEP_DURATION"],
          }),
        ),
      { timeout: 5_000 },
    );
  });

  it("empties its caches after the listening session dropped", async () => {
    const listener = (globalThis as Record<symbol, unknown>)[
      Symbol.for("healthlog.cacheInvalidationListener")
    ] as { client: { end(): Promise<void> } | null };
    expect(listener.client).not.toBeNull();
    await listener.client!.end();
    // Written while no session listened: the notice for it would be lost.
    caches.insightsDerived.set(cell, { grid: "missed notice" });
    await vi.waitFor(
      () => expect(caches.insightsDerived.get(cell)).toBeNull(),
      { timeout: 15_000, interval: 250 },
    );
  }, 20_000);
});
