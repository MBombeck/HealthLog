import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/arrivals/measurement-emit", () => ({
  emitInsertedMeasurementArrivals: vi.fn(async () => undefined),
}));
vi.mock("@/lib/daily/morning-refresh-trigger", () => ({
  maybeEnqueueMorningRefresh: vi.fn(async () => undefined),
}));
vi.mock("@/lib/illness/safety-floor-check", () => ({
  runSafetyFloorCheck: vi.fn(async () => undefined),
}));
vi.mock("@/lib/measurement-reminders/satisfy-due", () => ({
  satisfyAfterEntry: vi.fn(async () => undefined),
}));
vi.mock("@/lib/rollups/after-measurement-mutation", () => ({
  afterMeasurementMutation: vi.fn(async () => ({ rollupFailed: false })),
}));

import { closedBlockKeyPart, inputsKeyPart } from "@/lib/cache/closed-block";
import { cached, caches } from "@/lib/cache/server-cache";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { afterReadingsCreated } from "../after-readings-created";

const USER = "user-1";
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 8));
const OPEN = `${USER}|default`;
const CLOSED = `${USER}|block|${closedBlockKeyPart(day(10))}`;
const SLEEP = `${USER}|sleep|${inputsKeyPart(["SLEEP_DURATION"])}`;

/** Which cells a reader has to compute again. */
async function dropped(): Promise<string[]> {
  const again: string[] = [];
  for (const key of [OPEN, CLOSED, SLEEP]) {
    await cached(caches.analytics, key, async () => {
      again.push(key);
      return { v: 2 };
    });
  }
  return again;
}

const weight = (measuredAt: Date) => ({
  id: "m1",
  type: "WEIGHT" as const,
  value: 80,
  measuredAt,
  glucoseContext: null,
});
const user = { id: USER, timezone: "UTC" };

describe("the caches after a reading entered by hand", () => {
  beforeEach(async () => {
    caches.analytics.deleteByPrefix("");
    vi.mocked(afterMeasurementMutation).mockClear();
    for (const key of [OPEN, CLOSED, SLEEP]) {
      await cached(caches.analytics, key, async () => ({ v: 1 }));
    }
  });

  it("keeps older closed blocks and cells of other types", async () => {
    await afterReadingsCreated(user, [weight(day(20))], { via: "manual" });
    expect(await dropped()).toEqual([OPEN]);
  });

  it("drops a closed block the reading falls into", async () => {
    await afterReadingsCreated(user, [weight(day(5))], { via: "manual" });
    expect(await dropped()).toEqual([OPEN, CLOSED]);
  });

  it("drops the block a replaced reading moved out of", async () => {
    await afterReadingsCreated(user, [weight(day(20))], {
      via: "manual",
      replacedAt: new Map([["m1", day(5)]]),
    });
    expect(await dropped()).toEqual([OPEN, CLOSED]);
    expect(vi.mocked(afterMeasurementMutation).mock.calls[0][1]).toEqual([
      { type: "WEIGHT", measuredAt: day(20) },
      { type: "WEIGHT", measuredAt: day(5) },
    ]);
  });
});
