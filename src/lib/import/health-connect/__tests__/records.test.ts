import { describe, expect, it } from "vitest";

import { mapPhoneFoldedHour, mapHourlyPulse, mapLiveRecord } from "../records";
import {
  hcFlowLevel,
  hcHydrationMl,
  hcPeriodEpochDays,
  isHeavierFlow,
} from "../mapper";
import {
  hcAggregateSchema,
  hcRecordSchema,
} from "@/lib/validations/health-connect-sync";

const ID = "6b1f0c2e-1a2b-4c3d-8e9f-0123456789ab";

function record(raw: unknown) {
  return hcRecordSchema.parse(raw);
}

const map = (r: ReturnType<typeof record>) => mapLiveRecord(r, "UTC");

describe("mapLiveRecord", () => {
  it("maps a spot reading through the export's own spec", () => {
    const mapped = map(
      record({
        id: ID.toUpperCase(),
        type: "WeightRecord",
        deviceType: 3,
        package: "com.withings.wiscale2",
        device: { manufacturer: "Withings", model: "Body+" },
        time: "2026-11-30T06:12:00Z",
        fields: { weight: 81_250 },
      }),
    );
    expect(mapped).toEqual({
      kind: "rows",
      sameReadingCheck: true,
      skipped: [],
      rows: [
        {
          type: "WEIGHT",
          value: 81.25,
          valueMin: undefined,
          valueMax: undefined,
          measuredAt: new Date("2026-11-30T06:12:00Z"),
          externalId: `hc:${ID}`,
          sleepStage: null,
          glucoseContext: null,
          deviceType: "scale",
          origin: "com.withings.wiscale2|Withings Body+",
        },
      ],
    });
  });

  it("keeps a blood pressure pair together and drops half of one", () => {
    const pair = map(
      record({
        id: ID,
        type: "BloodPressureRecord",
        time: "2026-11-30T06:12:00Z",
        fields: { systolic: 121, diastolic: 79 },
      }),
    );
    expect(pair.kind === "rows" && pair.rows.map((r) => r.type)).toEqual([
      "BLOOD_PRESSURE_SYS",
      "BLOOD_PRESSURE_DIA",
    ]);
    const half = map(
      record({
        id: ID,
        type: "BloodPressureRecord",
        time: "2026-11-30T06:12:00Z",
        fields: { systolic: 121 },
      }),
    );
    expect(half).toMatchObject({ rows: [], skipped: ["no_value"] });
  });

  it("converts glucose to mg/dL and reads the meal relation as the export does", () => {
    const mapped = map(
      record({
        id: ID,
        type: "BloodGlucoseRecord",
        time: "2026-11-30T06:12:00Z",
        fields: { level: 5.5, relation_to_meal: "2" },
      }),
    );
    expect(mapped.kind === "rows" && mapped.rows[0]).toMatchObject({
      type: "BLOOD_GLUCOSE",
      glucoseContext: "FASTING",
    });
  });

  it("writes one row per heart-rate sample keyed by its instant", () => {
    const mapped = map(
      record({
        id: ID,
        type: "HeartRateRecord",
        start: "2026-11-30T07:00:00Z",
        end: "2026-11-30T07:01:00Z",
        samples: [
          { time: "2026-11-30T07:00:10Z", bpm: 62 },
          { time: "2026-11-30T07:00:40Z", bpm: 64 },
        ],
      }),
    );
    expect(
      mapped.kind === "rows" && mapped.rows.map((r) => r.externalId),
    ).toEqual([
      `hc:${ID}:${Date.parse("2026-11-30T07:00:10Z")}`,
      `hc:${ID}:${Date.parse("2026-11-30T07:00:40Z")}`,
    ]);
  });

  it("maps sleep stages, leaves out unknown and out-of-bed beside real ones", () => {
    const at = (h: number) =>
      new Date(Date.UTC(2026, 10, 29, 22 + h)).toISOString();
    const mapped = map(
      record({
        id: ID,
        type: "SleepSessionRecord",
        start: at(0),
        end: at(4),
        stages: [
          { start: at(0), end: at(1), stage: 4 },
          { start: at(1), end: at(2), stage: 0 },
          { start: at(2), end: at(3), stage: 3 },
          { start: at(3), end: at(4), stage: 6 },
        ],
      }),
    );
    expect(mapped).toMatchObject({
      kind: "rows",
      skipped: ["unknown_stage", "out_of_bed"],
    });
    expect(
      mapped.kind === "rows" && mapped.rows.map((r) => [r.sleepStage, r.value]),
    ).toEqual([
      ["CORE", 60],
      ["REM", 60],
    ]);
  });

  it("makes a session without stages one asleep stretch", () => {
    const mapped = map(
      record({
        id: ID,
        type: "SleepSessionRecord",
        start: "2026-11-29T23:00:00Z",
        end: "2026-11-30T06:00:00Z",
      }),
    );
    expect(mapped.kind === "rows" && mapped.rows).toMatchObject([
      { sleepStage: "ASLEEP", value: 420, externalId: `hc:${ID}` },
    ]);
  });
});

describe("mapHourlyPulse", () => {
  it("puts the mean in the middle of the local hour, as the export's fold does", () => {
    const row = mapHourlyPulse({
      metric: "HEART_RATE_BPM",
      hour: "2026-03-01T07",
      zoneOffsetSeconds: 3600,
      avg: 64.26,
      min: 51,
      max: 92,
    });
    expect(row).toMatchObject({
      type: "PULSE",
      value: 64.3,
      valueMin: 51,
      valueMax: 92,
      // 07:30 local at UTC+1 is 06:30Z.
      measuredAt: new Date("2026-03-01T06:30:00Z"),
      externalId: "stats:HKQuantityTypeIdentifierHeartRate:2026-03-01T07",
    });
  });
});

describe("mapLiveRecord: menstruation", () => {
  it("puts a flow record on its local day, at its own offset", () => {
    // 23:30 UTC at +02:00 is the next local day.
    const mapped = mapLiveRecord(
      record({
        id: ID,
        type: "MenstruationFlowRecord",
        time: "2026-11-29T23:30:00Z",
        zoneOffsetSeconds: 7200,
        flow: 3,
      }),
      "UTC",
    );
    expect(mapped).toEqual({
      kind: "cycle",
      days: [
        {
          dayKey: "2026-11-30",
          flow: "HEAVY",
          externalId: `hc:${ID}`,
          fromPeriod: false,
        },
      ],
    });
  });

  it("reads a flow record without an offset in the account's zone", () => {
    const mapped = mapLiveRecord(
      record({
        id: ID,
        type: "MenstruationFlowRecord",
        time: "2026-11-29T23:30:00Z",
        flow: 0,
      }),
      "Europe/Berlin",
    );
    expect(mapped.kind === "cycle" && mapped.days[0]).toMatchObject({
      dayKey: "2026-11-30",
      // Unknown amount reads as light, as the export does.
      flow: "LIGHT",
    });
  });

  it("fills every local day of a period, clipped at fifteen", () => {
    const mapped = mapLiveRecord(
      record({
        id: ID,
        type: "MenstruationPeriodRecord",
        start: "2026-11-27T06:00:00Z",
        end: "2026-11-30T00:00:00Z",
        startZoneOffsetSeconds: 3600,
        endZoneOffsetSeconds: 3600,
      }),
      "UTC",
    );
    expect(mapped.kind).toBe("cycle");
    const days = mapped.kind === "cycle" ? mapped.days : [];
    expect(days.map((d) => d.dayKey)).toEqual([
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
    ]);
    expect(days.every((d) => d.fromPeriod && d.flow === "LIGHT")).toBe(true);
    const epochDay = Date.parse("2026-11-27T00:00:00Z") / 86_400_000;
    expect(days[0]!.externalId).toBe(`hc:${ID}:${epochDay}`);

    const long = mapLiveRecord(
      record({
        id: ID,
        type: "MenstruationPeriodRecord",
        start: "2026-10-01T06:00:00Z",
        end: "2026-11-01T06:00:00Z",
      }),
      "UTC",
    );
    expect(long.kind === "cycle" && long.days.length).toBe(15);
  });

  it("maps an empty or inverted period to no days", () => {
    const mapped = mapLiveRecord(
      record({
        id: ID,
        type: "MenstruationPeriodRecord",
        start: "2026-11-27T06:00:00Z",
        end: "2026-11-27T06:00:00Z",
      }),
      "UTC",
    );
    expect(mapped).toEqual({ kind: "cycle", days: [] });
  });
});

describe("shared export mapping", () => {
  it("reads flow codes and period days the way the export import does", () => {
    expect([0, 1, 2, 3].map(hcFlowLevel)).toEqual([
      "LIGHT",
      "LIGHT",
      "MEDIUM",
      "HEAVY",
    ]);
    expect(isHeavierFlow("MEDIUM", "LIGHT")).toBe(true);
    expect(isHeavierFlow("LIGHT", "LIGHT")).toBe(false);
    expect(isHeavierFlow("LIGHT", null)).toBe(true);
    // An end exactly at local midnight does not reach into that day.
    expect(hcPeriodEpochDays(100, 102 * 86_400_000, 0)).toEqual([100, 101]);
  });

  it("turns hydration litres into the water nutrient's millilitres", () => {
    expect(hcHydrationMl(1.25)).toBe(1250);
  });
});

describe("types added after the first contract", () => {
  it("maps body water and bone mass through the export's specs, grams to kilograms", () => {
    const water = map(
      record({
        id: ID,
        type: "BodyWaterMassRecord",
        time: "2026-11-30T06:12:00Z",
        fields: { body_water_mass: 44_300 },
      }),
    );
    const bone = map(
      record({
        id: ID,
        type: "BoneMassRecord",
        time: "2026-11-30T06:12:00Z",
        fields: { mass: 3150 },
      }),
    );
    expect(water.kind === "rows" && water.rows).toMatchObject([
      { type: "TOTAL_BODY_WATER", value: 44.3 },
    ]);
    expect(bone.kind === "rows" && bone.rows).toMatchObject([
      { type: "BONE_MASS", value: 3.15 },
    ]);
  });

  it("maps a mindfulness session onto its minutes at its end", () => {
    const mapped = map(
      record({
        id: ID,
        type: "MindfulnessSessionRecord",
        start: "2026-11-30T06:00:00Z",
        end: "2026-11-30T06:12:30Z",
      }),
    );
    expect(mapped.kind === "rows" && mapped.rows).toMatchObject([
      {
        type: "MINDFUL_MINUTES",
        value: 12.5,
        measuredAt: new Date("2026-11-30T06:12:30Z"),
        externalId: `hc:${ID}`,
      },
    ]);
  });
});

describe("mapPhoneFoldedHour", () => {
  it("writes the fold's hourly row: its id, the mean unrounded, mid-hour", () => {
    const row = mapPhoneFoldedHour({
      metric: "OXYGEN_SATURATION_PCT",
      hour: "2026-07-14T03",
      zoneOffsetSeconds: 7200,
      avg: 289 / 3,
      min: 95,
      max: 98,
    });
    expect(row).toMatchObject({
      type: "OXYGEN_SATURATION",
      value: 289 / 3,
      valueMin: 95,
      valueMax: 98,
      // 03:30 local at UTC+2 is 01:30Z.
      measuredAt: new Date("2026-07-14T01:30:00Z"),
      externalId:
        "stats:HKQuantityTypeIdentifierOxygenSaturation:2026-07-14T03",
    });
  });

  it("writes an hour of respiratory rate the same way", () => {
    const hour = {
      metric: "RESPIRATORY_RATE_PER_MIN" as const,
      hour: "2026-07-14T03",
      zoneOffsetSeconds: 7200,
      avg: 14.25,
      min: 12,
      max: 17,
    };
    expect(mapPhoneFoldedHour(hour)).toMatchObject({
      type: "RESPIRATORY_RATE",
      value: 14.25,
      valueMin: 12,
      valueMax: 17,
      measuredAt: new Date("2026-07-14T01:30:00Z"),
      externalId: "stats:HKQuantityTypeIdentifierRespiratoryRate:2026-07-14T03",
    });
    // An outlier the phone should have left out is not taken in the mean.
    expect(hcAggregateSchema.safeParse(hour).success).toBe(true);
    expect(hcAggregateSchema.safeParse({ ...hour, max: 240 }).success).toBe(
      false,
    );
    expect(hcAggregateSchema.safeParse({ ...hour, min: 0 }).success).toBe(
      false,
    );
  });

  it("takes percent only, and the aggregate's fields only", () => {
    const base = {
      metric: "OXYGEN_SATURATION_PCT",
      hour: "2026-07-14T03",
      zoneOffsetSeconds: 0,
      avg: 96,
      min: 95,
      max: 97,
    };
    expect(hcAggregateSchema.safeParse(base).success).toBe(true);
    expect(hcAggregateSchema.safeParse({ ...base, max: 101 }).success).toBe(
      false,
    );
    expect(
      hcAggregateSchema.safeParse({ ...base, avg: 0.96, extra: 1 }).success,
    ).toBe(false);
  });
});
