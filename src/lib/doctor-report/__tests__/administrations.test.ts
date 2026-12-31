/**
 * What the report says a past dose was: the amount written with it, and never
 * one of the medication or a plan. A wrong amount is worse than none here.
 */
import { describe, expect, it } from "vitest";

import {
  buildAdministrationLedger,
  type IntakeEventRowForReport,
  type MedicationRowForReport,
} from "../medications";

function medication(
  over: Partial<MedicationRowForReport> = {},
): MedicationRowForReport {
  return {
    id: "m",
    name: "Ramipril",
    dose: "10 mg",
    unitsPerDose: 1,
    startsOn: null,
    endsOn: null,
    endedAt: null,
    oneShot: false,
    createdAt: new Date("2025-01-01T00:00:00Z"),
    doseSetAt: null,
    doseStoodSince: new Date("2026-02-01T00:00:00Z"),
    schedules: [
      {
        id: "live",
        windowStart: "08:00",
        windowEnd: "09:00",
        daysOfWeek: null,
        timesOfDay: ["08:00"],
        reminderGraceMinutes: null,
        rrule: "FREQ=DAILY",
        rollingIntervalDays: null,
        dose: "3 tablets",
        unitsPerDose: 3,
      },
    ],
    scheduleRevisions: [
      {
        id: "r",
        validFrom: new Date("2025-01-01T00:00:00Z"),
        validUntil: new Date("2026-01-10T12:00:00Z"),
        payload: [
          {
            timesOfDay: ["08:00"],
            windowStart: "08:00",
            windowEnd: "09:00",
            rrule: "FREQ=DAILY",
            dose: "2 tablets",
            unitsPerDose: 2,
          },
        ],
      },
    ],
    doseChanges: [],
    ...over,
  } as unknown as MedicationRowForReport;
}

const taken = (day: string, doseTaken: string | null = null) =>
  ({
    scheduledFor: new Date(`${day}T07:00:00Z`),
    takenAt: new Date(`${day}T07:05:00Z`),
    skipped: false,
    doseTaken,
    injectionSite: null,
    medication: { id: "m", name: "Ramipril" },
  }) as IntakeEventRowForReport;

const report = (
  event: IntakeEventRowForReport,
  over?: Partial<MedicationRowForReport>,
) => {
  const { administrations } = buildAdministrationLedger(
    [medication(over)],
    [event],
    "Europe/Berlin",
  );
  const { dose, doseText } = administrations![0]!;
  return { dose, doseText };
};

describe("the amount of a past dose in the report", () => {
  it("is the one written with the dose before all else", () => {
    expect(report(taken("2026-01-09", "2,5 mg"))).toEqual({
      doseText: "2,5 mg",
      dose: { value: 2.5, unit: "mg" },
    });
    for (const words of ["half a one", "1/2", "1½", "1 1/2 tablets"]) {
      expect(report(taken("2026-01-09", words))).toEqual({
        doseText: words,
        dose: null,
      });
    }
  });

  it("is no number where a thousands separator is possible", () => {
    for (const words of ["1,000 IU", "1.000 IE", "999,999 IU"]) {
      expect(report(taken("2026-01-09", words))).toEqual({
        doseText: words,
        dose: null,
      });
    }
  });

  it("is a number where a zero before the separator rules thousands out", () => {
    for (const [words, value] of [
      ["0,125 mg", 0.125],
      ["0.125 mg", 0.125],
      ["0,5 mg", 0.5],
    ] as const) {
      expect(report(taken("2026-01-09", words))).toEqual({
        doseText: words,
        dose: { value, unit: "mg" },
      });
    }
  });

  it("is left out when only a plan knows one, archived or today's", () => {
    for (const day of ["2026-01-09", "2026-01-11"]) {
      expect(report(taken(day))).toEqual({ doseText: null, dose: null });
    }
  });

  const step = (at: string, doseValue: number) => ({
    effectiveFrom: new Date(at),
    doseValue,
    doseUnit: "mg",
  });

  it("is the step in effect that day, a step entered later that day included", () => {
    const doseChanges = [
      step("2026-01-05T08:00:00Z", 5),
      step("2026-01-10T19:00:00Z", 7.5),
    ] as MedicationRowForReport["doseChanges"];
    const amount = (day: string) =>
      report(taken(day), { doseChanges, dose: "7.5 mg" }).dose;
    expect(amount("2026-01-04")).toBeNull();
    expect(amount("2026-01-09")).toEqual({ value: 5, unit: "mg" });
    expect(amount("2026-01-10")).toEqual({ value: 7.5, unit: "mg" });
  });

  it("is unknown from the last step on when the medication's dose moved", () => {
    const over = {
      doseChanges: [
        step("2026-01-05T08:00:00Z", 5),
        step("2026-01-10T08:00:00Z", 7.5),
      ] as MedicationRowForReport["doseChanges"],
      dose: "10 mg",
    };
    const dose = (more: Partial<MedicationRowForReport> = {}) =>
      report(taken("2026-01-20"), { ...over, ...more }).dose;
    expect(dose()).toBeNull();
    expect(report(taken("2026-01-09"), over).dose).toMatchObject({ value: 5 });
    // A step after the report's period explains the other amount.
    expect(dose({ _count: { doseChanges: 1 } })).toMatchObject({ value: 7.5 });
    // So does a step newer than the medication's own dose, but not an old one
    // that was only recorded later.
    const doseChanges = over.doseChanges.map((s) => ({
      ...s,
      createdAt: new Date("2026-02-02T00:00:00Z"),
    }));
    expect(dose({ doseChanges })).toBeNull();
    const doseStoodSince = new Date("2026-01-08T00:00:00Z");
    expect(dose({ doseChanges, doseStoodSince })).toMatchObject({ value: 7.5 });
  });

  it("is left out where the plans take different amounts", () => {
    const [plan] = medication().schedules;
    const over = {
      doseChanges: [
        step("2026-01-05T08:00:00Z", 5),
      ] as MedicationRowForReport["doseChanges"],
      dose: "5 mg",
      schedules: [plan!, { ...plan!, dose: "1 tablet" }],
    };
    expect(report(taken("2026-01-09"), over).dose).toBeNull();
    expect(report(taken("2026-01-09", "2 mg"), over).doseText).toBe("2 mg");
  });
});
