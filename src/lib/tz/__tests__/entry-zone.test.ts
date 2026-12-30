/**
 * What a person enters is read in the profile's zone, whatever the device's:
 * the field over a whole year in zones with odd offsets and odd changes, the
 * day of a list filter, and the start of a workout in the repeated hour
 * (#2279).
 */
import { afterEach, describe, expect, it } from "vitest";

import { dayBoundaryIso } from "@/components/measurements/list/list-model";
import { instantFieldValue, instantFromField } from "@/lib/tz/instant-field";
import {
  buildManualWorkoutEntry,
  emptyManualWorkoutDraft,
  manualWorkoutOriginalFromRow,
  type ManualWorkoutDraft,
  type ManualWorkoutOriginal,
} from "@/lib/workouts/manual-entry";

const suiteZone = process.env.TZ;
afterEach(() => {
  process.env.TZ = suiteZone;
});

describe("a year of instants through the field", () => {
  it.each([
    ["Asia/Tokyo", "Europe/Berlin"],
    ["America/New_York", "Asia/Kathmandu"],
    ["UTC", "America/Santiago"],
    ["UTC", "Australia/Lord_Howe"],
    ["UTC", "Africa/Casablanca"],
    ["UTC", "America/St_Johns"],
  ])("%s device, %s profile", (device, zone) => {
    process.env.TZ = device;
    const wrong: string[] = [];
    const step = 97 * 60_000;
    for (
      let t = Date.UTC(2026, 0, 1, 0, 7, 37, 123);
      t < Date.UTC(2027, 0, 1);
      t += step
    ) {
      const stored = new Date(t).toISOString();
      const text = instantFieldValue(stored, zone);
      if (instantFromField(text, zone, stored) !== stored) wrong.push(stored);
      const fresh = instantFromField(text, zone);
      if (!fresh || instantFieldValue(fresh, zone) !== text) wrong.push(text);
    }
    expect(wrong).toEqual([]);
  });
});

describe("dayBoundaryIso", () => {
  it.each(["Asia/Tokyo", "America/Los_Angeles", "UTC"])(
    "bounds the profile's day on a device in %s",
    (device) => {
      process.env.TZ = device;
      const day = (key: string) => [
        dayBoundaryIso(key, "start", "Europe/Berlin"),
        dayBoundaryIso(key, "end", "Europe/Berlin"),
      ];
      expect(day("2026-12-24")).toEqual([
        "2026-12-23T23:00:00.000Z",
        "2026-12-24T22:59:59.999Z",
      ]);
      // 25 hours long.
      expect(day("2026-10-25")).toEqual([
        "2026-10-24T22:00:00.000Z",
        "2026-10-25T22:59:59.999Z",
      ]);
    },
  );

  it("has no bound for an empty or unreadable day", () => {
    expect(dayBoundaryIso("", "start", "UTC")).toBeUndefined();
    expect(dayBoundaryIso("2026-12", "end", "UTC")).toBeUndefined();
    // Typed into the address by hand.
    for (const day of ["2026-99-99", "2026-02-31", "0000-00-00"]) {
      expect(() => dayBoundaryIso(day, "start", "UTC")).not.toThrow();
    }
  });
});

describe("a workout in the repeated hour", () => {
  const zone = "Europe/Berlin";
  const startOf = (
    draft: ManualWorkoutDraft,
    original?: ManualWorkoutOriginal,
  ) => {
    const built = buildManualWorkoutEntry(draft, {
      timezone: zone,
      unitPreference: "metric",
      locale: "en",
      externalId: "manual:x",
      now: new Date("2026-12-01T00:00:00Z"),
      original,
    });
    return built.ok ? built.entry.startedAt : built.errors;
  };

  it("takes the first pass for a new one", () => {
    expect(
      startOf({
        ...emptyManualWorkoutDraft(),
        sportType: "running",
        start: "2026-10-25T02:30",
        minutes: "10",
      }),
    ).toBe("2026-10-25T00:30:00.000Z");
  });

  it.each(["00", "01"])("stays in its pass on an edit (%s:30Z)", (hour) => {
    const original = manualWorkoutOriginalFromRow(
      {
        sportType: "running",
        startedAt: `2026-10-25T${hour}:30:00.000Z`,
        endedAt: `2026-10-25T${hour}:40:00.000Z`,
        durationSec: 600,
        distanceM: null,
        activeEnergyKcal: null,
        minHr: null,
        stepCount: null,
        elevationM: null,
        pauseDurationSec: null,
        storedAvgHr: null,
        storedMaxHr: null,
      },
      { timezone: zone, unitPreference: "metric", locale: "en" },
    );
    expect(
      startOf({ ...original.draft, start: "2026-10-25T02:40" }, original),
    ).toBe(`2026-10-25T${hour}:40:00.000Z`);
  });

  it("refuses a start that is no time", () => {
    expect(
      startOf({
        ...emptyManualWorkoutDraft(),
        sportType: "running",
        start: "2026-02-31T10:00",
        minutes: "10",
      }),
    ).toMatchObject({ start: expect.any(String) });
  });
});
