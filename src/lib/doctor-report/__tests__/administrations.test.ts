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
});
