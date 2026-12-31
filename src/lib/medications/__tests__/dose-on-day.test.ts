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

const NOW = new Date("2026-12-31T12:00:00Z");
const history = (
  steps: typeof STEPS,
  own: string | null = "7.5 mg",
  timeZone = "UTC",
) => doseHistory(steps, timeZone, own, NOW);

describe("the dose a medication had on a day", () => {
  it("is the last step on or before it, in any order of the rows", () => {
    for (const rows of [STEPS, [...STEPS].reverse()]) {
      const doses = history(rows, "7.5 mg", "Europe/Berlin");
      expect(doses.textOn("2026-01-15")).toBe("2.5 mg");
      expect(doses.textOn("2026-02-11")).toBe("2.5 mg");
      expect(doses.textOn("2026-03-10")).toBe("5 mg");
      expect(doses.textOn("2026-12-31")).toBe("7.5 mg");
    }
  });

  it("is unknown before the first step, never today's", () => {
    expect(history(STEPS).on("2026-01-14")).toBeNull();
    expect(history(STEPS).textOn("2026-01-14")).toBeNull();
  });

  it("names the medication's own dose only without any history", () => {
    expect(history([]).textOn("2026-01-14")).toBe("7.5 mg");
    expect(history([]).recordedOn("2026-01-14")).toBeNull();
    expect(history([]).at(NOW)).toBeNull();
    expect(history([], null).textOn("2026-01-14")).toBeNull();
  });

  it("is unknown from the last step on when the medication's dose moved without one", () => {
    const doses = history(STEPS, "10 mg");
    expect(doses.at(new Date("2026-06-10T08:00:00Z"))).toBeNull();
    expect(doses.textOn("2026-06-10")).toBeNull();
    // The steps before it stand, and today has the medication's own.
    expect(doses.textOn("2026-04-08")).toBe("5 mg");
    expect(doses.textOn("2026-12-31")).toBe("10 mg");
    expect(doses.recordedOn("2026-12-31")).toBeNull();
  });

  it("takes only an amount of the same kind for a disagreement", () => {
    for (const own of ["7,5 mg", "7.50MG", "7500 mcg", "0.0075 g", "1 pen"]) {
      expect(history(STEPS, own).recordedOn("2026-06-10")).toBe("7.5 mg");
    }
    for (const own of ["", "as directed", null]) {
      expect(history(STEPS, own).recordedOn("2026-06-10")).toBe("7.5 mg");
    }
    for (const own of ["7.5 mcg", "0.01 g", "5mg"]) {
      expect(history(STEPS, own).recordedOn("2026-06-10")).toBeNull();
    }
  });

  it("counts a step for its whole day, and the later of two", () => {
    const doses = history([...STEPS, step("2026-04-09T19:00:00Z", 10)], null);
    expect(doses.at(new Date("2026-04-09T06:00:00Z"))?.doseValue).toBe(10);
    expect(doses.at(new Date("2026-04-08T23:59:00Z"))?.doseValue).toBe(5);
  });

  it("leaves a step dated ahead for its day", () => {
    const planned = step("2027-01-10T08:00:00Z", 10);
    // The only step is still ahead: the medication's own dose is today's.
    const alone = history([planned]);
    expect(alone.textOn("2026-12-31")).toBe("7.5 mg");
    expect(alone.at(NOW)).toBeNull();
    expect(alone.textOn("2027-01-10")).toBe("10 mg");
    // It is no disagreement either: only the step that has begun is asked.
    const doses = history([...STEPS, planned]);
    expect(doses.recordedOn("2026-12-31")).toBe("7.5 mg");
  });

  it("reads days in the person's zone, a date-only step as its date", () => {
    // 23:30 UTC on 8 April is 9 April in Berlin, 8 April in New York.
    const late = [step("2026-04-08T23:30:00Z", 5)];
    const on8th = (steps: typeof STEPS, timeZone: string) =>
      history(steps, null, timeZone).recordedOn("2026-04-08");
    expect(on8th(late, "Europe/Berlin")).toBeNull();
    expect(on8th(late, "America/New_York")).toBe("5 mg");
    // Noon UTC stands for the date, also where it is already the next day.
    const stated = [step("2026-04-08T12:00:00Z", 5)];
    expect(on8th(stated, "Pacific/Auckland")).toBe("5 mg");
  });

  it("reads the wire's strings and skips an unreadable date", () => {
    const wire = [
      { effectiveFrom: "nonsense", doseValue: 1, doseUnit: "mg" },
      { effectiveFrom: "2026-01-01T08:00:00Z", doseValue: 2, doseUnit: "mg" },
    ];
    expect(doseHistory(wire, "UTC", null).textOn("2026-01-02")).toBe("2 mg");
  });
});

describe("plans with different amounts", () => {
  it("tells them by dose text or by units", () => {
    expect(plansDiffer([])).toBe(false);
    expect(plansDiffer([{ dose: "5 mg" }])).toBe(false);
    expect(plansDiffer([{ dose: null }, { unitsPerDose: null }])).toBe(false);
    // No count says one.
    expect(plansDiffer([{ unitsPerDose: 1 }, { unitsPerDose: null }])).toBe(
      false,
    );
    expect(plansDiffer([{ dose: "5 mg" }, { dose: null }])).toBe(true);
    expect(plansDiffer([{ unitsPerDose: 1 }, { unitsPerDose: 0.5 }])).toBe(
      true,
    );
  });
});
