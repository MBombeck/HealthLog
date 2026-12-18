/**
 * Where an invalidation has to reach: the cells whose inputs a write
 * changed, and only those, in this process and the others of a split
 * deployment, and never a cell older than the ceiling.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const executeRaw = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/db", () => ({ prisma: { $executeRaw: executeRaw } }));

import {
  __resetAllCachesForTests,
  caches,
  dayCellKey,
  ServerCache,
} from "../server-cache";
import {
  applyInvalidationNotice,
  invalidateUserHealthContext,
  invalidateUserMeasurements,
  invalidateUserMood,
} from "../invalidate";
import { readNotice } from "../cross-process";
import {
  readSnapshotCache,
  snapshotCacheKey,
  writeSnapshotCache,
} from "@/lib/ai/coach/snapshot-cache";
import { invalidateHealthProfileFactConsumers } from "@/lib/profile/health-facts";

const A = "user-a";
const B = "user-b";
const AT = new Date("2026-06-02T12:00:00Z");
const derivedCell = (u: string) =>
  dayCellKey(`${u}|batch|BMI,READINESS|en`, "Europe/Berlin", AT);
const targetsCell = (u: string) => dayCellKey(u, "Europe/Berlin", AT);
const nightCell = (u: string) =>
  dayCellKey(
    `${u}|daily-morning|2026-06-02|night|in:SLEEP_DURATION`,
    "Europe/Berlin",
    AT,
  );

function prime(): void {
  for (const u of [A, B]) {
    caches.insightsDerived.set(derivedCell(u), { grid: u });
    caches.insightsTargets.set(targetsCell(u), { targets: u });
    caches.analytics.set(nightCell(u), { night: u });
  }
}

beforeEach(() => {
  __resetAllCachesForTests();
  executeRaw.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a health-context write reaches the score grid and the targets", () => {
  it("an illness, cycle or pregnancy write deletes both, for that user only", () => {
    prime();
    invalidateUserHealthContext(A);
    expect(caches.insightsDerived.get(derivedCell(A))).toBeNull();
    expect(caches.insightsTargets.get(targetsCell(A))).toBeNull();
    expect(caches.insightsDerived.get(derivedCell(B))).not.toBeNull();
    expect(caches.insightsTargets.get(targetsCell(B))).not.toBeNull();
  });

  it("a life-fact write (the free weekdays the sleep rhythm reads) deletes the grid", async () => {
    prime();
    const tx = { user: { update: vi.fn(async () => ({})) } };
    await invalidateHealthProfileFactConsumers(
      A,
      tx as unknown as Parameters<
        typeof invalidateHealthProfileFactConsumers
      >[1],
    );
    expect(caches.insightsDerived.get(derivedCell(A))).toBeNull();
    expect(caches.insightsTargets.get(targetsCell(A))).toBeNull();
  });
});

describe("the Coach snapshot follows the same writes", () => {
  it("a measurement write drops the record's snapshots, and only those", () => {
    const mine = snapshotCacheKey(A, undefined);
    const theirs = snapshotCacheKey(B, undefined);
    writeSnapshotCache(mine, {} as Parameters<typeof writeSnapshotCache>[1]);
    writeSnapshotCache(theirs, {} as Parameters<typeof writeSnapshotCache>[1]);
    invalidateUserMeasurements(A, { types: ["HEART_RATE_VARIABILITY"] });
    expect(readSnapshotCache(mine)).toBeNull();
    expect(readSnapshotCache(theirs)).not.toBeNull();
  });
});

describe("a change of zone", () => {
  it("misses the previous zone's cell on the same calendar day", () => {
    // Noon UTC is 2 June in both zones.
    expect(dayCellKey("u|cell", "Europe/Berlin", AT)).not.toBe(
      dayCellKey("u|cell", "America/New_York", AT),
    );
  });
});

describe("the ceiling covers the stale window", () => {
  it("in a split deployment, never serves an entry past fifteen minutes after its insert", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "web");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    const key = dayCellKey(`${A}|default|en`, "UTC", AT);
    await caches.analytics.wrapSwr(key, async () => "before");
    vi.setSystemTime(new Date(AT.getTime() + 15 * 60_000 + 1_000));
    expect(caches.analytics.getAllowStale(key)).toBeNull();
  });

  it("a single process keeps its stale window: its own writes delete", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "all");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT);
    const key = dayCellKey(`${A}|default|en`, "UTC", AT);
    await caches.analytics.wrapSwr(key, async () => "before");
    vi.setSystemTime(new Date(AT.getTime() + 30 * 60_000));
    expect(caches.analytics.getAllowStale(key)?.value).toBe("before");
  });

  it("refuses a bucket whose fresh TTL is above the ceiling", () => {
    expect(
      () => new ServerCache({ maxEntries: 1, ttlMs: 16 * 60_000 }),
    ).toThrow(/ceiling/);
  });
});

describe("a measurement write deletes only the cells whose inputs it changed", () => {
  it("a sync of steps keeps last night's sleep cell", () => {
    prime();
    invalidateUserMeasurements(A, { types: ["STEP_COUNT"] });
    expect(caches.analytics.get(nightCell(A))).not.toBeNull();
    // The grid and the targets read steps.
    expect(caches.insightsDerived.get(derivedCell(A))).toBeNull();
    expect(caches.insightsTargets.get(targetsCell(A))).toBeNull();
  });

  it("a sync of sleep, or a write that does not name its types, drops it", () => {
    prime();
    invalidateUserMeasurements(A, { types: ["STEP_COUNT", "SLEEP_DURATION"] });
    expect(caches.analytics.get(nightCell(A))).toBeNull();
    caches.analytics.set(nightCell(A), { night: A });
    invalidateUserMeasurements(A);
    expect(caches.analytics.get(nightCell(A))).toBeNull();
  });
});

describe("a split deployment", () => {
  it("sends every invalidation to the other processes", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "worker");
    invalidateUserMood(A);
    await vi.waitFor(() => expect(executeRaw).toHaveBeenCalledTimes(1));
    const [, channel, payload] = executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      string,
      string,
    ];
    expect(channel).toBe("healthlog_cache");
    expect(JSON.parse(payload)).toMatchObject({ op: "mood", userId: A });
  });

  it("a single process sends nothing", async () => {
    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "all");
    invalidateUserMood(A);
    await new Promise((resolve) => setImmediate(resolve));
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("applies another process's notice here, and ignores its own", async () => {
    prime();
    applyInvalidationNotice({ op: "healthContext", userId: A });
    expect(caches.insightsDerived.get(derivedCell(A))).toBeNull();

    vi.stubEnv("HEALTHLOG_PROCESS_TYPE", "web");
    invalidateUserMood(B);
    await vi.waitFor(() => expect(executeRaw).toHaveBeenCalledTimes(1));
    const payload = (executeRaw.mock.calls[0] as unknown as string[])[2];
    expect(readNotice(payload)).toBeNull();
    expect(
      readNotice(JSON.stringify({ origin: "other", op: "mood", userId: B })),
    ).toEqual({ op: "mood", userId: B });
    expect(readNotice("not json")).toBeNull();
  });

  it("an unknown operation from a newer process empties that user's cells", () => {
    prime();
    applyInvalidationNotice({ op: "from-the-future", userId: A });
    expect(caches.analytics.get(nightCell(A))).toBeNull();
    expect(caches.analytics.get(nightCell(B))).not.toBeNull();
  });
});
