/**
 * The adult reference values (ESH blood pressure, WHO weight, ACE body fat,
 * AASM sleep, the step target) grade a record from 18 on. Below that the
 * readings stand alone unless the person or their guardian set an own target.
 */
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { isBpReadingInTarget } from "@/lib/analytics/bp-in-target";
import { getBpTargets } from "@/lib/analytics/bp-targets";
import { bpTargetZones } from "@/components/charts/bp-target-zones";
import { getRangeHint } from "@/components/dashboard/range-display";
import { lookupNormalRange } from "@/lib/insights/derived/norms";
import { getBloodPressureSystemPrompt } from "@/lib/ai/prompts/blood-pressure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getAllEffectiveRanges,
  getEffectiveRange,
  resolveEffectiveBpTargets,
  type ThresholdMetric,
} from "@/lib/analytics/effective-range";
import { resolveTileComparison } from "@/lib/dashboard/tile-comparison";
import { buildDashboardBands } from "@/lib/dashboard/bands";
import { resolveSeriesReferenceLines } from "@/lib/measurements/series-reference-lines";
import { resolveTrendVerdict } from "@/lib/targets/trend-verdict";
import { buildVitalTargets } from "@/lib/targets/vitals-builder";
import { buildSleepTarget } from "@/lib/targets/sleep-builder";
import type { DataSummary } from "@/lib/analytics/trends";

const NOW = new Date("2026-06-15T12:00:00Z");
const TZ = "Europe/Berlin";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const born = (age: number | null) =>
  age === null ? null : new Date(Date.UTC(2026 - age, 0, 10));
const profile = (age: number | null) => ({
  heightCm: 140,
  dateOfBirth: born(age),
  gender: "MALE",
  timezone: TZ,
});

const ADULT_ONLY: ThresholdMetric[] = [
  "WEIGHT",
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  "BODY_FAT",
  "SLEEP_DURATION",
  "ACTIVITY_STEPS",
  "TOTAL_BODY_WATER",
  "BONE_MASS",
];

const readings = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((daysAgo) => {
  const measuredAt = new Date(NOW.getTime() - daysAgo * 86_400_000);
  return [
    { type: "BLOOD_PRESSURE_SYS" as const, value: 104, measuredAt },
    { type: "BLOOD_PRESSURE_DIA" as const, value: 62, measuredAt },
  ];
});

const targetsFor = (
  age: number | null,
  more: Partial<Parameters<typeof buildVitalTargets>[0]> = {},
) => {
  const latest = {
    BLOOD_PRESSURE_SYS: 104,
    BLOOD_PRESSURE_DIA: 62,
    BODY_FAT: 18,
    ACTIVITY_STEPS: 6000,
  };
  const { targets } = buildVitalTargets({
    recentMeasurements: readings,
    stepDays: [],
    restingPulseProxy: [],
    latestByType: latest,
    average30ByType: latest,
    heightCm: 140,
    age,
    gender: "MALE",
    timezone: TZ,
    now: NOW,
    weightTargetOverride: null,
    ...more,
  });
  return (type: string) => targets.find((target) => target.type === type);
};

const summary = (value: number) =>
  ({ count: 20, latest: value, avg7: value, avg30: value }) as DataSummary;

const bandsFor = (age: number | null, thresholdsJson: unknown = null) =>
  buildDashboardBands({
    dateOfBirth: born(age),
    gender: "MALE",
    heightCm: 140,
    thresholdsJson,
    timezone: TZ,
    weightFraming: null,
  });

describe("under 18", () => {
  it.each([10, 17])("names no adult default at %i", (age) => {
    const all = getAllEffectiveRanges(profile(age), null);
    for (const metric of ADULT_ONLY) {
      expect(all[metric].range, metric).toBeNull();
      expect(all[metric].default, metric).toBeNull();
    }
    // The age table knows a child's resting pulse.
    expect(all.PULSE.range).not.toBeNull();
  });

  it.each([10, 17])(
    "shows the readings without band or rating at %i",
    (age) => {
      const target = targetsFor(age);
      for (const type of ["BLOOD_PRESSURE", "BODY_FAT", "ACTIVITY_STEPS"]) {
        const item = target(type)!;
        expect(item.current, type).not.toBeNull();
        expect(item.range, type).toBeNull();
        expect(item.classification, type).toBeNull();
      }
      expect(target("BLOOD_PRESSURE")!.current).toBe(104);
      expect(target("BLOOD_PRESSURE_IN_TARGET")).toBeUndefined();
    },
  );

  it("names no sleep band", () => {
    const input = {
      sleepStageRows: [],
      timezone: TZ,
      sourcePriorityJson: null,
      now: NOW,
    };
    expect(buildSleepTarget({ ...input, age: 10 }).range).toBeNull();
    expect(buildSleepTarget({ ...input, age: 18 }).range).not.toBeNull();
    expect(buildSleepTarget({ ...input, age: null }).range).not.toBeNull();
  });

  it.each([10, 17])("colours no dashboard tile or chart at %i", (age) => {
    const bands = bandsFor(age);
    expect(bands.bpTargets).toBeNull();
    expect(bands.bpSysRange).toBeNull();
    expect(bands.bpDiaRange).toBeNull();
    expect(bands.bodyFatBands).toEqual([]);
    expect(
      resolveTileComparison({
        summaries: {
          BLOOD_PRESSURE_SYS: summary(104),
          BLOOD_PRESSURE_DIA: summary(62),
        },
        bands,
        attention: {},
        t: (key) => key,
      }).bp,
    ).toBeUndefined();
  });

  it.each([10, 17])("draws no adult threshold line at %i", (age) => {
    const lines = (thresholdsJson: unknown) =>
      resolveSeriesReferenceLines("bloodPressure", {
        profile: profile(age),
        thresholdsJson,
        glucoseUnit: "mg/dL",
        t: (key) => key,
      });
    expect(lines(null)).toEqual([]);
    expect(
      lines({ BLOOD_PRESSURE_SYS: { min: 90, max: 110 } }).map((l) => l.value),
    ).toEqual([90, 110]);
  });

  it("judges no direction without an own target", () => {
    const verdict = (age: number, thresholdsJson: unknown = null) =>
      resolveTrendVerdict("BLOOD_PRESSURE_SYS", {
        profile: profile(age),
        thresholdsJson,
        referenceValue: 135,
        pregnancy: false,
      }).direction;
    expect(verdict(17)).toBe("neutral");
    expect(verdict(18)).toBe("up-bad");
    expect(verdict(17, { BLOOD_PRESSURE_SYS: { min: 90, max: 110 } })).toBe(
      "up-bad",
    );
  });

  it("keeps an own target, one side included", () => {
    const own = {
      BLOOD_PRESSURE_SYS: { min: 90, max: 110 },
      BLOOD_PRESSURE_DIA: { min: 50, max: 70 },
    };
    expect(
      getEffectiveRange("BLOOD_PRESSURE_SYS", profile(10), own).range,
    ).toMatchObject({ greenMin: 90, greenMax: 110 });
    expect(resolveEffectiveBpTargets(profile(10), own)).toEqual({
      sysLow: 90,
      sysHigh: 110,
      diaLow: 50,
      diaHigh: 70,
    });
    expect(bandsFor(10, own).bpSysRange).toMatchObject({ greenMin: 90 });

    const target = targetsFor(10, {
      thresholdsJson: own,
      bpTargetOverride: resolveEffectiveBpTargets(profile(10), own),
    });
    expect(target("BLOOD_PRESSURE")!.range).toEqual({ min: 90, max: 110 });
    expect(target("BLOOD_PRESSURE")!.source).toBe("Custom");
    // The adult category stays away beside an own target too.
    expect(target("BLOOD_PRESSURE")!.classification).toBeNull();

    const oneSide = targetsFor(10, {
      thresholdsJson: { BLOOD_PRESSURE_SYS: { min: 90, max: 110 } },
    });
    expect(oneSide("BLOOD_PRESSURE")!.range).toEqual({ min: 90, max: 110 });
  });
});

describe("from 18 on, and without a date of birth", () => {
  it("reads the adult defaults at 18", () => {
    const all = getAllEffectiveRanges(profile(18), null);
    for (const metric of ADULT_ONLY)
      expect(all[metric].range, metric).not.toBeNull();
    const target = targetsFor(18);
    expect(target("BLOOD_PRESSURE")!.range).toEqual({ min: 120, max: 129 });
    expect(target("BLOOD_PRESSURE")!.classification).not.toBeNull();
  });

  it("leaves an unknown age as it was", () => {
    const all = getAllEffectiveRanges(profile(null), null);
    expect(all.BLOOD_PRESSURE_SYS.range).toBeNull();
    expect(all.WEIGHT.range).not.toBeNull();
    expect(all.SLEEP_DURATION.range).not.toBeNull();
    const target = targetsFor(null);
    expect(target("BLOOD_PRESSURE")!.classification).not.toBeNull();
    expect(target("ACTIVITY_STEPS")!.range).not.toBeNull();
  });
});

describe("blood pressure below the band", () => {
  const adult = profile(40);

  it("is unremarkable down to the hypotension line", () => {
    expect(
      getEffectiveRange("BLOOD_PRESSURE_SYS", adult, null).range,
    ).toMatchObject({ greenMin: 120, unremarkableMin: 90 });
    expect(
      getEffectiveRange("BLOOD_PRESSURE_DIA", adult, null).range,
    ).toMatchObject({ greenMin: 70, unremarkableMin: 60 });
  });

  it("is judged by the colour as the in-target count judges it", () => {
    const targets = getBpTargets(adult.dateOfBirth as Date, "Europe/Berlin")!;
    expect(isBpReadingInTarget(119, 69, targets)).toBe(true);
    const { range } = getEffectiveRange("BLOOD_PRESSURE_SYS", adult, null);
    expect(range!.unremarkableMin).toBeLessThanOrEqual(119);
  });

  it("keeps the lower edge a person set", () => {
    expect(
      getEffectiveRange("BLOOD_PRESSURE_SYS", adult, {
        BLOOD_PRESSURE_SYS: { min: 110, max: 125 },
      }).range,
    ).not.toHaveProperty("unremarkableMin");
  });
});

describe("the readers outside the cards", () => {
  it("finds an age row for a child, never the nearest adult one", () => {
    expect(lookupNormalRange("RESPIRATORY_RATE", 10, "MALE")).not.toBeNull();
    expect(lookupNormalRange("VO2_MAX", 10, "MALE")).toBeNull();
    expect(lookupNormalRange("VO2_MAX", 18, "MALE")).not.toBeNull();
    expect(lookupNormalRange("GRIP_STRENGTH", 10, "MALE")).toBeNull();
  });

  it("gives the blood-pressure note no adult anchor under 18", () => {
    for (const locale of ["en", "de"] as const) {
      expect(getBloodPressureSystemPrompt(locale, true)).toContain("120-129");
      const child = getBloodPressureSystemPrompt(locale, false);
      expect(child).not.toContain("120-129");
      expect(child).not.toContain("140");
    }
  });

  it("draws the zone of the one side that has an own goal", () => {
    const own = { min: 90, max: 110 };
    expect(bpTargetZones(own, null, (key) => key)).toHaveLength(1);
    expect(bpTargetZones(null, null, (key) => key)).toBeUndefined();
  });

  it("names no amber below a band whose lower stretch is unremarkable", () => {
    const hint = (unremarkableMin?: number) =>
      renderToStaticMarkup(
        getRangeHint(
          "mmHg",
          {
            range: {
              greenMin: 120,
              greenMax: 129,
              orangeMin: unremarkableMin ?? 110,
              orangeMax: 139,
              unremarkableMin,
            },
          },
          (key) => key,
          String,
        ) as ReactElement,
      );
    expect(hint()).toContain("110-120");
    expect(hint(90)).not.toContain("90-");
  });
});
