/**
 * The dampers read the night only while it is current, the rule resting
 * pulse and HRV follow: the newest night with a reading can lie days back,
 * and a stale night must neither push out a fresh day value nor stop the
 * temperature ladder before a fresh type further down.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import type { RollupCoverageMap } from "@/lib/rollups/measurement-coverage";

const dayValues = new Map<string, { value: number; day: string }>();

vi.mock("../baseline", () => ({
  computeVitalsBaseline: vi.fn(async () => ({
    status: "ok",
    value: { center: 36.5, spread: 0.2 },
    provenance: { source: "live" },
    coverage: { historyDays: 30 },
  })),
}));

vi.mock("../coincident-deviation", () => ({
  readLatestDayMean: vi.fn(async (_userId: string, type: string) => {
    const v = dayValues.get(type);
    return v ? { ...v, lastAt: new Date(`${v.day}T07:00:00Z`) } : null;
  }),
}));

import { readLatestDayMean } from "../coincident-deviation";
import { readDampers, TEMPERATURE_DAMPER_LADDER } from "../readiness-factors";
import { getDerivedMetricMeta } from "../registry";
import type { NightVital } from "../readiness-night";
import type { BaselineProfile } from "../baseline";

const TODAY = "2026-12-12";
const STALE = "2026-12-08";
// 09:00 in UTC on the reader's today.
const NOW = new Date(`${TODAY}T09:00:00Z`);

function nightOf(type: MeasurementType, day: string, today: number) {
  return [
    type,
    {
      measure: type,
      today,
      day,
      lastAt: new Date(`${day}T06:00:00Z`),
      center: 36.5,
      spread: 0.2,
      historyNights: 20,
    } as unknown as NightVital,
  ] as const;
}

const coverage: RollupCoverageMap = new Map(
  ["WRIST_TEMPERATURE", "SKIN_TEMPERATURE", "OXYGEN_SATURATION"].map((t) => [
    t,
    true,
  ]),
);

const opts = {
  windowDays: 30,
  now: NOW,
  coverage,
  tz: "UTC",
  untilNow: false,
};

beforeEach(() => {
  dayValues.clear();
  vi.mocked(readLatestDayMean).mockClear();
});

describe("readDampers", () => {
  it("takes today's day value over a stale night", async () => {
    dayValues.set("OXYGEN_SATURATION", { value: 97, day: TODAY });
    const { spo2 } = await readDampers(
      "u1",
      {} as BaselineProfile,
      opts,
      new Map([nightOf("OXYGEN_SATURATION", STALE, 90)]),
      { todayKey: TODAY, hour: 9, latest: new Map() },
    );
    expect(spo2.day).toBe(TODAY);
    expect(spo2.reading?.today).toBe(97);
  });

  it("lets a stale wrist night fall through to a fresh skin temperature", async () => {
    dayValues.set("SKIN_TEMPERATURE", { value: 36.6, day: TODAY });
    const { temperature } = await readDampers(
      "u1",
      {} as BaselineProfile,
      opts,
      new Map([nightOf("WRIST_TEMPERATURE", STALE, 38)]),
      { todayKey: TODAY, hour: 9, latest: new Map() },
    );
    expect(temperature.type).toBe("SKIN_TEMPERATURE");
    expect(temperature.day).toBe(TODAY);
  });

  it("still reads a current night first", async () => {
    dayValues.set("OXYGEN_SATURATION", { value: 97, day: TODAY });
    const { spo2 } = await readDampers(
      "u1",
      {} as BaselineProfile,
      opts,
      new Map([nightOf("OXYGEN_SATURATION", TODAY, 95)]),
      { todayKey: TODAY, hour: 9, latest: new Map() },
    );
    expect(spo2.reading?.today).toBe(95);
    expect(spo2.source).toBe("live");
  });

  it("reads no day value when the type's newest reading is as old as its night", async () => {
    // The night read also names each type's newest reading. When that one is
    // quiet too, a day read could only find a value the blend drops.
    const { spo2 } = await readDampers(
      "u1",
      {} as BaselineProfile,
      opts,
      new Map([nightOf("OXYGEN_SATURATION", STALE, 90)]),
      {
        todayKey: TODAY,
        hour: 9,
        latest: new Map([
          ["OXYGEN_SATURATION", new Date(`${STALE}T06:00:00Z`)],
        ]),
      },
    );
    expect(spo2.value).toBeNull();
    const askedTypes = vi.mocked(readLatestDayMean).mock.calls.map((c) => c[1]);
    expect(askedTypes).not.toContain("OXYGEN_SATURATION");
  });
});

describe("what readiness is built from", () => {
  it("names the load and every damper in the registry", () => {
    // The registry's inputs decide which deselected measure takes readiness
    // out of every model's payload (`model-exclusions.ts`).
    expect(getDerivedMetricMeta("READINESS")?.inputs).toEqual(
      expect.arrayContaining([
        "STRAIN_SCORE",
        ...TEMPERATURE_DAMPER_LADDER,
        "OXYGEN_SATURATION",
      ]),
    );
  });
});
