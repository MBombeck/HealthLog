/**
 * The readings through the day, mapped from real Garmin answers: one day of
 * `dailyHeartRate`, `spo2acclimation` and `hrv/{date}` that a self-hoster
 * shared for this work, identifiers removed (`tests/fixtures/garmin/`).
 *
 * The three answers pin what the document does not say: heart-rate rows are
 * `[epoch ms, bpm]` with a null in a gap; `spO2SingleValues` can be null on a
 * day whose hourly averages are filled; and a night's HRV readings cross
 * midnight in local time while the answer is filed under the wake day.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { userDayKey } from "@/lib/tz/format";
import { isDenseIntradaySample } from "@/lib/measurements/dense-intraday-sources";
import { isFoldedWindowCandidate } from "@/lib/measurements/folded-window";
import { DEFAULT_SOURCE_PRIORITY } from "@/lib/validations/source-priority";

import {
  GARMIN_INTRADAY_PREFIX,
  garminIntradayExternalId,
  mapGarminHeartRateDay,
  mapGarminHrvDay,
  mapGarminSpo2Day,
} from "../intraday";
import type {
  GarminDailyHeartRate,
  GarminHrvDay,
  GarminSpo2Day,
} from "../wire-types";

const FIXTURES = join(process.cwd(), "tests/fixtures/garmin");

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
}

const heartRate = () => fixture<GarminDailyHeartRate>("daily-heart-rate.json");
const spo2 = () => fixture<GarminSpo2Day>("spo2-day.json");
const hrv = () => fixture<GarminHrvDay>("hrv-day.json");

/** The watch's zone on the sample day: local is GMT minus five hours. */
const WATCH_ZONE = "America/New_York";
const DAY = "2026-12-03";

describe("heart rate through the day", () => {
  it("maps every reading of the day to PULSE on its own instant, and skips the gap", () => {
    const body = heartRate();
    const rows = mapGarminHeartRateDay(body, DAY);
    const raw = body.heartRateValues!;
    expect(raw).toHaveLength(707);
    // One row of the answer carries a null heart rate.
    expect(rows).toHaveLength(706);
    expect(rows[0]).toEqual({
      type: "PULSE",
      value: 79,
      unit: "bpm",
      measuredAt: new Date(1_796_274_000_000),
      externalId: "intraday:hr:1796274000000",
      deviceType: "watch",
    });
    // The local day of every reading is the requested one.
    for (const row of rows) {
      expect(userDayKey(row.measuredAt, WATCH_ZONE)).toBe(DAY);
      expect(row.externalId.startsWith(GARMIN_INTRADAY_PREFIX)).toBe(true);
    }
    expect(new Set(rows.map((r) => r.externalId)).size).toBe(rows.length);
  });

  it("reads the columns by their descriptors", () => {
    const body = heartRate();
    body.heartRateValueDescriptors = [
      { index: 1, key: "timestamp" },
      { index: 0, key: "heartrate" },
    ];
    body.heartRateValues = body.heartRateValues!.map((r) =>
      r ? [r[1]!, r[0]!] : r,
    );
    expect(mapGarminHeartRateDay(body, DAY)).toEqual(
      mapGarminHeartRateDay(heartRate(), DAY),
    );
  });

  it("drops a reading outside the answer's own window, such as one in seconds", () => {
    const body = heartRate();
    body.heartRateValues = [
      [1_796_274_000, 70],
      [1_796_274_000_000, 71],
    ];
    expect(mapGarminHeartRateDay(body, DAY).map((r) => r.value)).toEqual([71]);
  });

  it("keys a reading on its instant, so an overlapping day maps to the same rows", () => {
    // The same answer read for the neighbouring date (a re-read, a range
    // that overlaps) produces the same keys, which the insert then skips.
    const a = mapGarminHeartRateDay(heartRate(), DAY).map((r) => r.externalId);
    const b = mapGarminHeartRateDay(heartRate(), "2026-12-04").map(
      (r) => r.externalId,
    );
    expect(b).toEqual(a);
  });

  it("maps nothing from an empty answer", () => {
    expect(mapGarminHeartRateDay(null, DAY)).toEqual([]);
    expect(mapGarminHeartRateDay({ heartRateValues: null }, DAY)).toEqual([]);
  });
});

describe("SpO2 readings", () => {
  it("reads the hourly averages when spO2SingleValues is null", () => {
    const body = spo2();
    expect(body.spO2SingleValues).toBeNull();
    expect(body.spO2HourlyAverages).toHaveLength(24);
    const rows = mapGarminSpo2Day(body, DAY);
    // Four of the hours carry no level.
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({
      type: "OXYGEN_SATURATION",
      value: 93,
      unit: "%",
      measuredAt: new Date(1_796_274_000_000),
      externalId: "intraday:spo2:1796274000000",
      deviceType: "watch",
    });
    for (const row of rows) {
      expect(row.value).toBeGreaterThan(50);
      expect(row.value).toBeLessThanOrEqual(100);
      expect(userDayKey(row.measuredAt, WATCH_ZONE)).toBe(DAY);
    }
  });

  it("never stores the monitoring-environment level as oxygen", () => {
    const levels = new Set(
      (
        spo2() as { monitoringEnvironmentValues: number[][] }
      ).monitoringEnvironmentValues.map((r) => r[1]),
    );
    for (const row of mapGarminSpo2Day(spo2(), DAY)) {
      expect(levels.has(row.value)).toBe(false);
    }
  });

  it("prefers the single readings when Garmin sends them, and leaves out one it marks unplottable", () => {
    const body = spo2();
    body.spO2SingleValues = [
      [1_796_280_000_000, 96, true],
      [1_796_280_060_000, 61, false],
      [1_796_280_120_000, 95, true],
    ];
    const rows = mapGarminSpo2Day(body, DAY);
    expect(rows.map((r) => [r.measuredAt.getTime(), r.value])).toEqual([
      [1_796_280_000_000, 96],
      [1_796_280_120_000, 95],
    ]);
  });
});

describe("overnight HRV readings", () => {
  it("places each reading on its GMT instant, across local midnight", () => {
    const body = hrv();
    const raw = body.hrvReadings!;
    expect(raw).toHaveLength(83);
    // Filed under the wake day, started the evening before.
    expect(body.hrvSummary?.calendarDate).toBe(DAY);
    expect(raw[0]!.readingTimeLocal!.slice(0, 10)).toBe("2026-12-02");

    const rows = mapGarminHrvDay(body, DAY);
    expect(rows).toHaveLength(83);
    expect(rows[0]).toEqual({
      type: "HRV_RMSSD",
      value: 31,
      unit: "ms",
      measuredAt: new Date("2026-12-03T02:33:37.000Z"),
      externalId: `intraday:hrv:${Date.parse("2026-12-03T02:33:37.000Z")}`,
      deviceType: "watch",
    });
    // The local day a reading falls on is its own local date, not the day
    // the answer was filed under: the evening half of the night stays on the
    // evening's day.
    const days = new Set<string>();
    rows.forEach((row, i) => {
      const local = raw[i]!.readingTimeLocal!.slice(0, 10);
      expect(userDayKey(row.measuredAt, WATCH_ZONE)).toBe(local);
      days.add(local);
    });
    expect([...days].sort()).toEqual(["2026-12-02", "2026-12-03"]);
  });

  it("falls back to the local time and the answer's offset without a GMT time", () => {
    const body = hrv();
    const withGmt = mapGarminHrvDay(body, DAY);
    body.hrvReadings = body.hrvReadings!.map((r) => ({
      hrvValue: r!.hrvValue,
      readingTimeLocal: r!.readingTimeLocal,
    }));
    expect(mapGarminHrvDay(body, DAY)).toEqual(withGmt);
  });

  it("maps a night without readings (Garmin's 204) to nothing", () => {
    expect(mapGarminHrvDay(null, DAY)).toEqual([]);
  });
});

describe("the readings in the dense tier", () => {
  it("marks only the readings as samples, not Garmin's nightly values", () => {
    expect(isDenseIntradaySample("GARMIN", "intraday:hr:1")).toBe(true);
    expect(isDenseIntradaySample("GARMIN", "sleep:2026-12-03:spo2")).toBe(
      false,
    );
    expect(isDenseIntradaySample("GARMIN", "hrv:2026-12-03:hrv_rmssd")).toBe(
      false,
    );
    expect(isDenseIntradaySample("OURA", "heartrate:x")).toBe(true);
  });

  it("checks an old reading against the fold, never an old nightly value", () => {
    const old = new Date(Date.now() - 200 * 86_400_000);
    const at = (type: "OXYGEN_SATURATION" | "HRV_RMSSD", externalId: string) =>
      isFoldedWindowCandidate({
        type,
        source: "GARMIN",
        externalId,
        measuredAt: old,
      });
    expect(at("OXYGEN_SATURATION", garminIntradayExternalId("spo2", old))).toBe(
      true,
    );
    expect(at("HRV_RMSSD", garminIntradayExternalId("hrvReadings", old))).toBe(
      true,
    );
    expect(at("OXYGEN_SATURATION", "sleep:2026-01-01:spo2")).toBe(false);
    expect(at("HRV_RMSSD", "hrv:2026-01-01:hrv_rmssd")).toBe(false);
  });

  it("lists Garmin under pulse in the source order, with the other watches", () => {
    const pulse = DEFAULT_SOURCE_PRIORITY.pulse as string[];
    expect(pulse.indexOf("GARMIN")).toBe(pulse.indexOf("GOOGLE_HEALTH") + 1);
    expect(DEFAULT_SOURCE_PRIORITY.spo2).toContain("GARMIN");
    expect(DEFAULT_SOURCE_PRIORITY.hrvRmssd).toContain("GARMIN");
  });
});
