import { describe, expect, it } from "vitest";

import { isModelVisibleMeasurementType } from "@/lib/ai/model-bound-data";
import {
  MEASUREMENT_LEAF_GROUP,
  REPORT_GROUPS,
} from "@/lib/report-selection/catalogue";
import { resolveToCanonicalUnit } from "@/lib/measurements/unit-aliases";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";
import { moduleForMeasurementType } from "@/lib/modules/measurement-scope";
import { getSignal } from "@/lib/signals/registry";

import { papNightExternalId } from "../pap-night-resolve";
import { PAP_TYPES } from "../pap-nights";

const at = (iso: string, type = "PAP_AHI", timeZone?: string) => ({
  type,
  measuredAt: new Date(iso),
  timeZone,
});

describe("the night a sleep apnea figure belongs to", () => {
  it("is the local day the therapy ended on, as for sleep", () => {
    const tz = "Europe/Berlin";
    expect(papNightExternalId(at("2026-12-24T05:40:00Z"), tz)).toBe(
      "pap-night:2026-12-24",
    );
    // 23:30 UTC is half past midnight in Berlin: the next day's night.
    expect(papNightExternalId(at("2026-12-24T23:30:00Z"), tz)).toBe(
      "pap-night:2026-12-25",
    );
    expect(
      papNightExternalId(at("2026-12-24T23:30:00Z"), "America/New_York"),
    ).toBe("pap-night:2026-12-24");
  });

  it("follows the zone the reading was taken in", () => {
    expect(
      papNightExternalId(
        at("2026-12-24T23:30:00Z", "PAP_USAGE", "America/New_York"),
        "Europe/Berlin",
      ),
    ).toBe("pap-night:2026-12-24");
  });

  it("holds on the days the clock changes", () => {
    const tz = "Europe/Berlin";
    for (const [iso, day] of [
      ["2026-10-24T22:10:00Z", "2026-10-25"],
      ["2026-10-25T22:50:00Z", "2026-10-25"],
      ["2027-03-27T23:10:00Z", "2027-03-28"],
      ["2027-03-28T21:50:00Z", "2027-03-28"],
    ] as const) {
      expect(papNightExternalId(at(iso), tz), iso).toBe(`pap-night:${day}`);
    }
  });

  it("keys no other type", () => {
    expect(
      papNightExternalId(at("2026-12-24T05:40:00Z", "WEIGHT"), "UTC"),
    ).toBeNull();
  });
});

describe("what the four figures are held to", () => {
  it("belong to the sleep module and never reach a model or an MCP client", () => {
    for (const type of PAP_TYPES) {
      expect(moduleForMeasurementType(type), type).toBe("sleep");
      expect(isModelVisibleMeasurementType(type), type).toBe(false);
      const { surfaces, normalRange } = getSignal(type)!;
      expect(surfaces, type).toEqual({
        detailPage: false,
        correlationEligible: false,
        coachSnapshot: false,
        mcp: false,
      });
      expect(normalRange, type).toBeUndefined();
    }
  });

  it("are a report part of their own", () => {
    const group = REPORT_GROUPS.find((g) => g.id === "sleepApnea");
    expect(group?.leaves).toEqual([...PAP_TYPES]);
    expect(MEASUREMENT_LEAF_GROUP.SLEEP_DURATION).toBe("sleepRecovery");
  });

  it("take what devices show, a usage of zero and a total leak included", () => {
    for (const [type, value] of [
      ["PAP_USAGE", 0],
      ["PAP_USAGE", 612],
      ["PAP_AHI", 0],
      ["PAP_LEAK", 0],
      ["PAP_LEAK", 95],
      ["PAP_PRESSURE", 30],
    ] as const) {
      expect(validateMeasurementRange(type, value), type).toBeNull();
    }
    expect(validateMeasurementRange("PAP_USAGE", 1441)).not.toBeNull();
    expect(validateMeasurementRange("PAP_PRESSURE", 0)).not.toBeNull();
  });

  it("read the units device reports are written in", () => {
    const read = (type: string, value: number, unit: string) =>
      resolveToCanonicalUnit(type, value, unit);
    expect(read("PAP_USAGE", 7.5, "h")).toEqual({
      value: 450,
      unit: "minutes",
    });
    expect(read("PAP_USAGE", 450, "min")?.value).toBe(450);
    expect(read("PAP_AHI", 2.1, "/h")).toEqual({
      value: 2.1,
      unit: "events/h",
    });
    expect(read("PAP_LEAK", 0.18, "L/s")).toEqual({
      value: 10.8,
      unit: "L/min",
    });
    expect(read("PAP_PRESSURE", 10, "hPa")).toEqual({
      value: 10.2,
      unit: "cmH2O",
    });
    expect(read("PAP_PRESSURE", 10, "psi")).toBeNull();
    // A leak in a pressure unit is a slip, not a reading.
    expect(read("PAP_LEAK", 10, "hPa")).toBeNull();
  });
});
