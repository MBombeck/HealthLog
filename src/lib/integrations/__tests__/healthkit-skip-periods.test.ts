import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { connectionDelivers, skipBundlesOf } from "../healthkit-skip-periods";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const hoursAgo = (h: number) =>
  new Date(NOW.getTime() - h * 3_600_000).toISOString();

describe("connectionDelivers", () => {
  it.each([
    [null, false],
    [{ state: "ok", reason: "data_arriving", since: null }, true],
    [{ state: "limited", reason: "plan_limited", since: null }, true],
    [
      {
        state: "action_required",
        reason: "reauth_required",
        since: hoursAgo(1),
      },
      false,
    ],
    [
      { state: "degraded", reason: "unexpected_silence", since: hoursAgo(1) },
      false,
    ],
    [{ state: "degraded", reason: "sync_stalled", since: hoursAgo(1) }, false],
    [
      { state: "degraded", reason: "provider_errors", since: hoursAgo(23) },
      true,
    ],
    [
      { state: "degraded", reason: "provider_errors", since: hoursAgo(25) },
      false,
    ],
    [{ state: "degraded", reason: "provider_errors", since: null }, false],
  ] as const satisfies ReadonlyArray<
    readonly [Parameters<typeof connectionDelivers>[0], boolean]
  >)("%o delivers: %s", (health, expected) => {
    expect(connectionDelivers(health, NOW)).toBe(expected);
  });
});

describe("skipBundlesOf", () => {
  const since = new Date("2025-01-10T05:12:00.000Z");
  const until = new Date("2026-11-30T05:47:00.000Z");

  it("groups metrics of one span and keeps two spans of one metric apart", () => {
    expect(
      skipBundlesOf([
        { source: "OURA", type: "WEIGHT", since, until: null },
        { source: "OURA", type: "BODY_FAT", since, until: null },
        { source: "OURA", type: "SLEEP_DURATION", since, until },
        {
          source: "OURA",
          type: "SLEEP_DURATION",
          since: new Date("2026-12-08T04:55:00.000Z"),
          until: null,
        },
      ]),
    ).toEqual([
      {
        bundleId: "com.ouraring.oura",
        types: ["HKCategoryTypeIdentifierSleepAnalysis"],
        since: since.toISOString(),
        until: until.toISOString(),
      },
      {
        bundleId: "com.ouraring.oura",
        types: [
          "HKQuantityTypeIdentifierBodyFatPercentage",
          "HKQuantityTypeIdentifierBodyMass",
        ],
        since: since.toISOString(),
      },
      {
        bundleId: "com.ouraring.oura",
        types: ["HKCategoryTypeIdentifierSleepAnalysis"],
        since: "2026-12-08T04:55:00.000Z",
      },
    ]);
  });

  it("never names a day total or heart rate", () => {
    expect(
      skipBundlesOf([
        { source: "GARMIN", type: "ACTIVITY_STEPS", since, until: null },
        { source: "GARMIN", type: "PULSE", since, until: null },
      ]),
    ).toEqual([]);
  });
});
