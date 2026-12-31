/**
 * The scale `computeReadiness` puts a vital on, read off the finished score:
 * once for a vital of the night and once for one of the day. The pure scorer
 * has its own tests; these fail when either path stops using it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";

const night = vi.hoisted(() => ({ read: vi.fn() }));
const days = vi.hoisted(() => ({
  center: 14,
  spread: 2,
  today: 14,
  type: "RESPIRATORY_RATE",
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: { findMany: vi.fn(async () => []) },
    moodEntry: { findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/modules/gate", () => ({ resolveModuleMap: async () => ({}) }));
vi.mock("@/lib/measurements/hrv-measure-read", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/measurements/hrv-measure-read")
  >()),
  readPrimaryHrvMeasure: async () => "HRV_RMSSD",
}));
vi.mock("../readiness-night", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../readiness-night")>()),
  readNightVitals: night.read,
}));
vi.mock("../baseline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../baseline")>()),
  computeVitalsBaseline: vi.fn(
    async (_user: string, _profile: unknown, opts: { type: string }) =>
      opts.type === days.type
        ? {
            status: "ok",
            value: { center: days.center, spread: days.spread },
            provenance: { source: "live" },
            coverage: { historyDays: 30 },
          }
        : {
            status: "insufficient",
            provenance: { source: "none" },
            coverage: { historyDays: 0 },
          },
  ),
}));
vi.mock("../coincident-deviation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../coincident-deviation")>()),
  readLatestDayMean: vi.fn(async (_user: string, type: string) =>
    type === days.type
      ? { value: days.today, day: "2026-06-02", lastAt: NOW }
      : null,
  ),
}));

import { computeReadiness } from "../readiness";

const NOW = new Date("2026-06-02T08:00:00Z");

/** Last night's reading of one vital against its usual range. */
function lastNight(
  measure: MeasurementType,
  today: number,
  center: number,
  spread: number,
) {
  return [
    measure,
    {
      measure,
      today,
      center,
      spread,
      day: "2026-06-02",
      lastAt: NOW,
      historyNights: 20,
    },
  ] as const;
}

async function partsOf() {
  const result = await computeReadiness(
    "u1",
    { ageYears: 40, sex: "MALE" },
    {
      now: NOW,
      tz: "UTC",
      coverage: new Map(
        ["PULSE", "HRV_RMSSD", "RESPIRATORY_RATE"].map((t) => [t, false]),
      ),
    },
  );
  if (result.status !== "ok") throw new Error("no readiness");
  return Object.fromEntries(result.value.components.map((c) => [c.key, c]));
}

beforeEach(() => {
  days.today = 14;
  night.read.mockResolvedValue({
    vitals: new Map([
      lastNight("PULSE", 55, 50, 10),
      lastNight("HRV_RMSSD", 38, 50, 12),
    ]),
    latest: new Map(),
    load: { status: "insufficient" },
  });
});

describe("the readiness scale of a vital", () => {
  it("costs a night vital half its points half way to the edge, all at the edge", async () => {
    const parts = await partsOf();
    expect(parts.rhr).toMatchObject({ value: 50, measure: "PULSE" });
    expect(parts.hrv).toMatchObject({ value: 0, measure: "HRV_RMSSD" });
  });

  it("puts a day vital on the same scale", async () => {
    days.today = 15;
    expect((await partsOf()).respiratory!.value).toBe(50);
    days.today = 16;
    expect((await partsOf()).respiratory!.value).toBe(0);
  });

  it("says which parts lie within the usual range", async () => {
    days.today = 16.1;
    const parts = await partsOf();
    expect(parts.rhr!.withinUsual).toBe(true);
    expect(parts.hrv!.withinUsual).toBe(true);
    expect(parts.respiratory!.withinUsual).toBeUndefined();
  });
});
