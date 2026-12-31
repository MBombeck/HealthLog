import { describe, expect, it } from "vitest";

import { doseHistory, plansDiffer } from "../dose-on-day";

const step = (effectiveFrom: string, doseValue: number) => ({
  effectiveFrom: new Date(effectiveFrom),
  doseValue,
  doseUnit: "mg",
});
const STEPS = [
  step("2026-01-15T08:00:00Z", 2.5),
  step("2026-02-12T08:00:00Z", 5),
  step("2026-04-09T08:00:00Z", 7.5),
];

describe("the dose a medication had on a day", () => {
  it("is the last step on or before it, in any order of the rows", () => {
    for (const rows of [STEPS, [...STEPS].reverse()]) {
      const history = doseHistory(rows, "Europe/Berlin");
      expect(history.textOn("2026-01-15", "9 mg")).toBe("2.5 mg");
      expect(history.textOn("2026-02-11", "9 mg")).toBe("2.5 mg");
      expect(history.textOn("2026-03-10", "9 mg")).toBe("5 mg");
      expect(history.textOn("2026-12-31", "9 mg")).toBe("7.5 mg");
    }
  });

  it("is unknown before the first step, never today's", () => {
    const history = doseHistory(STEPS, "UTC");
    expect(history.on("2026-01-14")).toBeNull();
    expect(history.textOn("2026-01-14", "7.5 mg")).toBeNull();
  });

  it("names the medication's own dose only without any history", () => {
    expect(doseHistory([], "UTC").textOn("2026-01-14", "5 mg")).toBe("5 mg");
    expect(doseHistory([], "UTC").textOn("2026-01-14")).toBeNull();
    expect(doseHistory([], "UTC").at(new Date())).toBeNull();
  });

  it("counts a step for its whole day, and the later of two", () => {
    const history = doseHistory(
      [...STEPS, step("2026-04-09T19:00:00Z", 10)],
      "UTC",
    );
    expect(history.at(new Date("2026-04-09T06:00:00Z"))?.doseValue).toBe(10);
    expect(history.at(new Date("2026-04-08T23:59:00Z"))?.doseValue).toBe(5);
  });

  it("leaves a step dated ahead for its day", () => {
    const planned = step("2027-01-10T08:00:00Z", 10);
    const now = new Date("2026-12-31T12:00:00Z");
    // The only step is still ahead: the medication's own dose is today's.
    const alone = doseHistory([planned], "UTC", now);
    expect(alone.isEmpty).toBe(true);
    expect(alone.textOn("2026-12-31", "7.5 mg")).toBe("7.5 mg");
    expect(alone.at(now)).toBeNull();
    expect(alone.textOn("2027-01-10", "7.5 mg")).toBe("10 mg");
    const history = doseHistory([...STEPS, planned], "UTC", now);
    expect(history.textOn("2026-12-31", "9 mg")).toBe("7.5 mg");
  });

  it("reads days in the person's zone, a date-only step as its date", () => {
    // 23:30 UTC on 8 April is 9 April in Berlin, 8 April in New York.
    const late = [step("2026-04-08T23:30:00Z", 5)];
    expect(doseHistory(late, "Europe/Berlin").on("2026-04-08")).toBeNull();
    expect(doseHistory(late, "America/New_York").on("2026-04-08")).not.toBe(
      null,
    );
    // Noon UTC stands for the date, also where it is already the next day.
    const stated = [step("2026-04-08T12:00:00Z", 5)];
    expect(doseHistory(stated, "Pacific/Auckland").on("2026-04-08")).not.toBe(
      null,
    );
  });

  it("reads the wire's strings and skips an unreadable date", () => {
    const history = doseHistory(
      [
        { effectiveFrom: "nonsense", doseValue: 1, doseUnit: "mg" },
        { effectiveFrom: "2026-01-01T08:00:00Z", doseValue: 2, doseUnit: "mg" },
      ],
      "UTC",
    );
    expect(history.textOn("2026-01-02")).toBe("2 mg");
  });
});

describe("plans with different amounts", () => {
  it("tells them by dose text or by units", () => {
    expect(plansDiffer([])).toBe(false);
    expect(plansDiffer([{ dose: "5 mg" }])).toBe(false);
    expect(plansDiffer([{ dose: null }, { unitsPerDose: null }])).toBe(false);
    expect(plansDiffer([{ dose: "5 mg" }, { dose: null }])).toBe(true);
    expect(plansDiffer([{ unitsPerDose: 1 }, { unitsPerDose: 0.5 }])).toBe(
      true,
    );
  });
});
